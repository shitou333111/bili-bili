"use client";

/**
 * 弹幕共享库 · /danmu 独立页面主容器
 * 布局（所有状态统一）：
 *   第一行：标题横幅（标题独占一行；宽屏副标题跟在标题后，窄屏为灯泡图标点击弹出提示）
 *   第二行：数据库统计卡片
 *   第三行：弹幕查询卡片（未登录时为登录提示卡片）
 *   底部：   「说明」折叠卡（原理 / 指南 / 权益规则精简合并）
 * 登录后的「我的权益」收进右上角用户 badge 弹窗；弹幕同步全自动（登录后自动同步 + 每天 05:00 定时更新），无手动同步入口。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { authApi } from "@/lib/api";
import { DANMU_RULES } from "@/lib/danmu/rules";
import { showToast } from "@/lib/toast";
import type { DanmuMeData, DanmuStats, DanmuSyncJob } from "@/lib/danmu/types";
import SiteHomeButton from "@/components/SiteHomeButton";
import DanmuAnchorView from "./DanmuAnchorView";
import DanmuBrowse from "./DanmuBrowse";
import { Avatar, BackToTopButton, BulbIcon, ChatIcon, LockIcon, formatCount } from "./DanmuCommon";
import DanmuEntitlementModal from "./DanmuEntitlementModal";
import DanmuInfoCollapsible, { DanmuStatsCard } from "./DanmuInfoSections";
import DanmuLiveView from "./DanmuLiveView";
import DanmuLoginModal from "./DanmuLoginModal";
import DanmuUserView from "./DanmuUserView";
import {
  danmuGet,
  loadRecent,
  makeRecentItem,
  saveRecent,
  type DanmuRecentItem,
} from "./danmu-client";

type LoggedInMe = Extract<DanmuMeData, { loggedIn: true }>;
type View =
  | { kind: "home" }
  | { kind: "live"; key: string }
  | { kind: "user"; name: string }
  | { kind: "anchor"; uid: number; info?: { name?: string; face?: string } };

const POLL_INTERVAL_MS = 2500;

const R = DANMU_RULES;
const SUBTITLE = `弹幕来源于主播 · 粉丝借助爱播的权益才可以查询 · 仅可查看最近 ${R.windowDays} 天弹幕 · 数据更新延迟一天`;

// ==================== 主容器 ====================

export default function DanmuShareApp() {
  const [stats, setStats] = useState<DanmuStats | null>(null);
  const [me, setMe] = useState<DanmuMeData | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [entitlementOpen, setEntitlementOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const [tipTop, setTipTop] = useState(56);
  const [view, setView] = useState<View>({ kind: "home" });
  const [syncJob, setSyncJob] = useState<DanmuSyncJob | null>(null);
  const [refreshingEntitlement, setRefreshingEntitlement] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [recent, setRecent] = useState<DanmuRecentItem[]>([]);

  const recentRef = useRef<DanmuRecentItem[]>([]);
  recentRef.current = recent;
  const handledJobsRef = useRef<Set<string>>(new Set());
  /** 同步进行中按进度节流刷新权益：场次陆续入库时（≥1000 条即可成为有效主播）尽早识别，不必等任务全部结束 */
  const progressRefreshRef = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const tipBtnRef = useRef<HTMLButtonElement | null>(null);

  const refreshStats = useCallback(async () => {
    const res = await danmuGet<DanmuStats>("/api/danmu/stats");
    if (res.code === 0 && res.data) setStats(res.data);
  }, []);

  const refreshMe = useCallback(async (force = false) => {
    const res = await danmuGet<DanmuMeData>(
      "/api/danmu/me",
      force ? { refresh: 1 } : undefined,
    );
    if (res.code !== 0 || !res.data) return;
    setMe(res.data);
    if (res.data.loggedIn) {
      setSyncJob(res.data.sync ?? null);
    } else {
      setSyncJob(null);
    }
  }, []);

  // 首次挂载
  useEffect(() => {
    setRecent(loadRecent());
    void refreshStats();
    void refreshMe();
  }, [refreshStats, refreshMe]);

  // 自动同步任务运行中（登录后自动同步 / 每日定时同步）：轮询进度，结束后刷新权益、统计与列表
  const pollJobId = syncJob && syncJob.status === "running" ? syncJob.id : null;
  useEffect(() => {
    if (!pollJobId) return;
    let stopped = false;
    const tick = async () => {
      const res = await danmuGet<DanmuSyncJob>("/api/danmu/sync/status", { job: pollJobId });
      if (stopped) return;
      if (res.code === 0 && res.data) {
        const next = res.data;
        setSyncJob(next);
        if (next.status !== "running") {
          const key = `${next.id}:${next.status}`;
          if (!handledJobsRef.current.has(key)) {
            handledJobsRef.current.add(key);
            // 强制重拉灯牌（同「刷新灯牌」）：避免同步完成后仍命中之前缓存的不完整灯牌数据
            void refreshMe(true);
            void refreshStats();
            setDataVersion((v) => v + 1);
            if (next.status === "error") {
              if (next.totalLives > 0 || next.newLives > 0 || next.updatedLives > 0) {
                showToast(`弹幕自动同步失败：${next.message || "未知错误"}`, "error");
              }
            } else if (next.newLives > 0 || next.updatedLives > 0) {
              showToast(next.message || "直播弹幕已自动更新");
            }
          }
        } else {
          // 同步进行中：场次/消息数有变化时节流重算权益（登录后前几场入库即可能达标）
          const progressKey = `${next.newLives}:${next.updatedLives}:${next.totalMessages}`;
          const now = Date.now();
          if (
            progressKey !== progressRefreshRef.current.key &&
            now - progressRefreshRef.current.at >= 4000
          ) {
            progressRefreshRef.current = { key: progressKey, at: now };
            void refreshMe();
          }
        }
      } else if (res.code === 404) {
        // 任务丢失（如服务重启）：刷新一次权益，避免页面停在没有权益的旧状态
        setSyncJob(null);
        void refreshMe(true);
      }
    };
    const timer = window.setInterval(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [pollJobId, refreshMe, refreshStats]);

  const handleRefreshEntitlement = useCallback(async () => {
    setRefreshingEntitlement(true);
    try {
      await refreshMe(true);
      await refreshStats();
      showToast("已刷新权益状态与粉丝灯牌");
    } finally {
      setRefreshingEntitlement(false);
    }
  }, [refreshMe, refreshStats]);

  const handleLoginSuccess = useCallback(() => {
    setLoginOpen(false);
    // 刚扫码登录：强制重拉一次灯牌（忽略缓存），同时拿到同步任务状态进入进度轮询
    void refreshMe(true);
    void refreshStats();
    setDataVersion((v) => v + 1);
  }, [refreshMe, refreshStats]);

  const handleLogout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // 忽略网络错误，本地仍按退出处理
    }
    setMe({ loggedIn: false });
    setSyncJob(null);
    setView({ kind: "home" });
    setEntitlementOpen(false);
    showToast("已退出登录");
  }, []);

  const pushRecent = useCallback(
    (input: { type: "live" | "user"; target: string; title?: string; sub?: string }) => {
      const next = makeRecentItem(recentRef.current, input);
      recentRef.current = next;
      setRecent(next);
      saveRecent(next);
    },
    [],
  );

  const openLive = useCallback(
    (key: string, meta?: { title?: string; sub?: string }) => {
      setView({ kind: "live", key });
      pushRecent({ type: "live", target: key, title: meta?.title, sub: meta?.sub });
    },
    [pushRecent],
  );

  const openUser = useCallback(
    (name: string, meta?: { count?: number; lives?: number }) => {
      setView({ kind: "user", name });
      const sub = meta
        ? `${formatCount(meta.count ?? 0)} 条弹幕 · ${formatCount(meta.lives ?? 0)} 场`
        : recentRef.current.find((r) => r.type === "user" && r.target === name)?.sub;
      pushRecent({ type: "user", target: name, title: name, sub });
    },
    [pushRecent],
  );

  const openAnchor = useCallback(
    (uid: number, info?: { name?: string; face?: string }) => {
      setView({ kind: "anchor", uid, info });
    },
    [],
  );

  const clearRecent = useCallback(() => {
    recentRef.current = [];
    setRecent([]);
    saveRecent([]);
  }, []);

  const toggleTip = useCallback(() => {
    if (tipOpen) {
      setTipOpen(false);
      return;
    }
    const rect = tipBtnRef.current?.getBoundingClientRect();
    setTipTop(rect ? rect.bottom + 8 : 56);
    setTipOpen(true);
  }, [tipOpen]);

  // 提示面板水平居中、纵向贴在灯泡按钮下方：滚动 / 窗口尺寸变化时跟随按钮
  useEffect(() => {
    if (!tipOpen) return;
    const update = () => {
      const rect = tipBtnRef.current?.getBoundingClientRect();
      if (rect) setTipTop(rect.bottom + 8);
    };
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [tipOpen]);

  const loggedInMe: LoggedInMe | null = me !== null && me.loggedIn === true ? me : null;
  const ent = loggedInMe?.entitlement ?? null;

  return (
    <div
      className="danmu-page min-h-screen text-[#1f2428]"
      style={{
        background:
          "radial-gradient(1100px 600px at 8% -10%, rgba(120,200,220,0.30), transparent 60%), radial-gradient(900px 600px at 100% 0%, rgba(150,170,255,0.26), transparent 55%), #dde5eb",
      }}
    >
      <div className="mx-auto w-full max-w-[1100px] px-2 pb-6 pt-5 sm:px-6">
        {/* 页头横幅：标题独占一行；宽屏副标题随行显示；窄屏灯泡弹出提示；整行不换行 */}
        <header className="flex flex-nowrap items-center gap-2 sm:gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#1f2428] text-white shadow-sm sm:h-7 sm:w-7 sm:rounded-xl">
              <ChatIcon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
            <h1 className="shrink-0 whitespace-nowrap text-[17px] font-semibold leading-tight sm:text-[20px]">
              弹幕共享库
            </h1>
            <p className="hidden min-w-0 truncate text-[12px] text-black/50 lg:block">{SUBTITLE}</p>
            <div className="relative shrink-0 lg:hidden">
              <button
                ref={tipBtnRef}
                type="button"
                onClick={toggleTip}
                aria-label="查看页面说明"
                aria-expanded={tipOpen}
                className={`flex h-6 w-6 items-center justify-center rounded-full border transition ${
                  tipOpen
                    ? "border-[#e3c98a] bg-[#fdf6ea] text-[#8a5a12]"
                    : "border-black/[0.06] bg-white/70 text-[#8a5a12] hover:border-[#e3c98a] hover:bg-[#fdf6ea]"
                }`}
              >
                <BulbIcon className="h-3.5 w-3.5" />
              </button>
              {tipOpen ? (
                <>
                  <button
                    type="button"
                    aria-label="关闭提示"
                    tabIndex={-1}
                    onClick={() => setTipOpen(false)}
                    className="fixed inset-0 z-20 cursor-default"
                  />
                  <div
                    style={{ top: tipTop }}
                    className="fixed left-1/2 z-30 w-[260px] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-2xl border border-black/[0.08] bg-white p-3 text-[12px] leading-5 text-black/60 shadow-[0_16px_40px_rgba(0,0,0,0.16)]"
                  >
                    {SUBTITLE}
                  </div>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {loggedInMe ? (
              <>
                <button
                  type="button"
                  onClick={() => setEntitlementOpen(true)}
                  title="点击查看我的权益"
                  className="flex min-w-0 max-w-[136px] items-center gap-1.5 rounded-2xl border border-black/[0.06] bg-white/80 py-1 pl-1 pr-2 text-left shadow-sm backdrop-blur transition hover:border-[#7fc3d6] sm:max-w-[240px] sm:gap-2 sm:pr-2.5"
                >
                  <Avatar face={loggedInMe.user.face} name={loggedInMe.user.uname} size={24} />
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-tight">
                    {loggedInMe.user.uname}
                  </span>
                  {ent?.entitled ? (
                    <span className="shrink-0 rounded-full bg-[#e7f6ef] px-1.5 py-[1px] text-[9.5px] font-semibold leading-tight text-[#1f7a55]">
                      {ent.viaSelfAnchor ? "主播" : "粉丝"}
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-full bg-[#fdf6ea] px-1.5 py-[1px] text-[9.5px] font-semibold leading-tight text-[#8a5a12]">
                      暂无权益
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="shrink-0 rounded-full border border-black/10 bg-white/60 px-2 py-1.5 text-[11.5px] text-black/55 transition hover:bg-white hover:text-black/80 sm:px-3 sm:text-[12px]"
                >
                  退出
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setLoginOpen(true)}
                className="shrink-0 rounded-full bg-[#1f2428] px-3.5 py-2 text-[12.5px] font-medium text-white shadow-sm transition hover:opacity-90 active:scale-[0.98] sm:px-4 sm:text-[13px]"
              >
                扫码登录
              </button>
            )}
          </div>
        </header>

        {/* 内容区 */}
        {me === null ? (
          <div className="mt-4 rounded-3xl border border-black/[0.06] bg-white/80 px-3 py-16 text-center text-[13px] text-black/40 shadow-sm backdrop-blur">
            正在读取账号信息…
          </div>
        ) : view.kind === "live" && loggedInMe ? (
          <DanmuLiveView
            key={view.key}
            liveKey={view.key}
            onBack={() => {
              setView({ kind: "home" });
              void refreshMe();
            }}
            onOpenUser={(name) => openUser(name)}
            onRequireLogin={() => setLoginOpen(true)}
          />
        ) : view.kind === "user" && loggedInMe ? (
          <DanmuUserView
            key={view.name}
            name={view.name}
            onBack={() => {
              setView({ kind: "home" });
              void refreshMe();
            }}
            onOpenLive={(key, meta) => openLive(key, meta)}
            onRequireLogin={() => setLoginOpen(true)}
          />
        ) : view.kind === "anchor" && loggedInMe ? (
          <DanmuAnchorView
            key={view.uid}
            uid={view.uid}
            info={view.info}
            myMid={loggedInMe.user.mid}
            onBack={() => {
              setView({ kind: "home" });
              void refreshMe();
            }}
            onOpenLive={(key, meta) => openLive(key, meta)}
            onRequireLogin={() => setLoginOpen(true)}
          />
        ) : (
          <>
            {/* 数据库统计行（所有状态都在最上方） */}
            <DanmuStatsCard stats={stats} />

            {loggedInMe ? (
              /* 弹幕查询卡片 */
              <DanmuBrowse
                me={loggedInMe}
                dataVersion={dataVersion}
                recent={recent}
                onOpenLive={openLive}
                onOpenUser={openUser}
                onOpenAnchor={openAnchor}
                onClearRecent={clearRecent}
              />
            ) : (
              /* 未登录：登录提示卡片 */
              <section className="mt-4 rounded-3xl border border-black/[0.06] bg-white/80 px-3 py-9 text-center shadow-sm backdrop-blur sm:px-6 sm:py-11">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#eef5f8] text-[#27566a]">
                  <LockIcon className="h-6 w-6" />
                </div>
                <h2 className="mt-3 text-[16px] font-semibold text-[#1f2428]">
                  登录后才可以查询弹幕内容
                </h2>
                <p className="mx-auto mt-1.5 max-w-[600px] text-[12.5px] leading-6 text-black/55">
                  主播扫码登录后会上传其直播间弹幕，自动获得权益。
                  <br />
                  粉丝灯牌 ≥ {R.minMedalLevel}{" "}
                  级的粉丝，也获得查看全站弹幕的权益。
                </p>
                <button
                  type="button"
                  onClick={() => setLoginOpen(true)}
                  className="mt-4 rounded-full bg-[#1f2428] px-6 py-2.5 text-[13.5px] font-medium text-white shadow-sm transition hover:opacity-90 active:scale-[0.98]"
                >
                  扫码登录
                </button>
              </section>
            )}
          </>
        )}

        {/* 底部「说明」折叠卡（所有视图都显示） */}
        <DanmuInfoCollapsible />

        <SiteHomeButton />
      </div>

      <BackToTopButton />

      {loginOpen ? (
        <DanmuLoginModal
          open={loginOpen}
          onClose={() => setLoginOpen(false)}
          onSuccess={handleLoginSuccess}
        />
      ) : null}

      {loggedInMe && entitlementOpen ? (
        <DanmuEntitlementModal
          me={loggedInMe}
          syncJob={syncJob}
          refreshing={refreshingEntitlement}
          onRefresh={() => void handleRefreshEntitlement()}
          onClose={() => setEntitlementOpen(false)}
        />
      ) : null}
    </div>
  );
}
