"use client";

import { useState, useEffect, useRef, useMemo, useCallback, memo } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { BarChart, Bar, XAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { toPng } from "html-to-image";
import { isMobileDevice } from "@/lib/device";
import { serverApiUrl, serverPost, pageUrl, isTauri } from "@/lib/server-api";
import { dataFetch, type FetchProgress } from "@/lib/client-fetch";
import { clientLog, readLocalClientLog } from "@/lib/client-log";
import { uploadAllUserData } from "@/lib/stats-client";
import { cacheGet, cacheSet, cacheClearMid, cacheCachedMids, cacheKeys } from "@/lib/idb-cache";
import { computeBlindBoxFromRecords, type BlindBoxCalcRecord, type BlindBoxGiftMeta, type BlindBoxRewardBagGift } from "@/lib/blind-box-calc";
import { reportUserLeaderboard } from "@/lib/leaderboard-report";
import { useOnlineStatus } from "@/lib/use-online";
import { BLIND_BOX_CONFIG } from "@/lib/config";
import { getBlindBoxCardBg, HISTORICAL_PNL_BG } from "@/lib/layout";
import { getPlatform } from "@/lib/platform";
import { refreshGiftData } from "@/lib/gift-local-store";
import SynthesisActivityCard from "@/components/SynthesisActivityCard";
import AnchorDataModule from "@/components/AnchorDataModule";
import DataInitOverlay from "@/components/DataInitOverlay";
import PayHistoryGuideModal from "@/components/PayHistoryGuideModal";
import AutostartCard from "@/components/AutostartCard";
import AvatarBubbleChart, { type BubbleItem } from "@/components/AvatarBubbleChart";
import BottomDock, { type DockTabKey } from "@/components/BottomDock";
import PieTooltip from "@/components/PieTooltip";
import VolumeIcon from "@/components/VolumeIcon";
import { showToast } from "@/lib/toast";
import { accountApi } from "@/lib/api";
import { getFetchRate, setFetchRate, DEFAULT_FETCH_RATE, MIN_FETCH_RATE, MAX_FETCH_RATE } from "@/lib/anchor-gifts-client";
import { saveMobileOrDownload } from "@/lib/save-image";
import {
  downloadBackupFile,
  importBackupFile,
  getLastBackupSavedAt,
  setLastBackupSavedAt,
  formatBackupDate,
  savedWithinOneYear,
} from "@/lib/backup/client";
import Dropdown from "@/components/Dropdown";
import { RevenueModuleContent } from "@/components/RevenueModuleContent";
import MedicalFeeSettlement from "@/components/MedicalFeeSettlement";
import { fetchFollowingAnchors, likeAnchors, loadLikedAnchorsToday, markAnchorLikedToday, DAILY_ANCHOR_LIMIT, type LikeAnchor } from "@/lib/like-client";
import { hasLiveRoom as checkAccountHasLiveRoom } from "@/lib/medical-client";
import ScreenshotViewer from "@/components/ScreenshotViewer";
import RedLotteryEntryCard from "@/components/RedLotteryEntryCard";
import SponsorCard from "@/components/SponsorCard";
import BiliSimulator from "@/components/bili-simulator/BiliSimulator";
import { getStreamerInfoByUid, getHistory, addHistory, getBadgeColor, type StreamerInfo, type HistoryEntry } from "@/components/bili-simulator/liveStream";
import RealActivityModal from "@/components/RealActivityModal";
import InAppWebViewer from "@/components/InAppWebViewer";
import RecommendedAnchors from "@/components/RecommendedAnchors";
import LotteryPage from "@/components/LotteryPage";
import AutoLotteryPage from "@/components/AutoLotteryPage";
import { useAutoLotteryRunning } from "@/lib/auto-lottery-status";
import WindowTitleBar from "@/components/WindowTitleBar";
import InfoHint from "@/components/InfoHint";
import {
  getVersionDisplay,
  checkForUpdates,
  applyHotUpdate,
  applyNativeUpdate,
  downloadNativeSilently,
  installDownloadedNative,
  notifyAppReady,
  restartApp,
  detectPlatform,
  formatHotUpdateVersion,
  type UpdateCheckResult,
  type VersionDisplay,
} from "@/lib/updater";
import { compactBuildDate } from "@/lib/build-info";
import { usePwaUpdate } from "@/lib/use-pwa-update";

// Android/Tauri：关闭应用窗口（栈空时第二次按返回才调用）。非 Tauri 环境忽略。
async function closeApp() {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  } catch {
    // 非 Tauri（浏览器调试等）下忽略，交由浏览器默认行为处理
  }
}

// Promise 超时包装：超时后 reject，避免冷启动更新检查/下载永久卡在启动画面
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function formatTimestamp(ts: number) {
  const date = new Date(ts * 1000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const mins = String(date.getMinutes()).padStart(2, "0");
  const secs = String(date.getSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${mins}:${secs}`;
}

/** 相对时间文案（用于"浏览器缓存 · X前更新"提示） */
function fmtAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  return `${Math.floor(hr / 24)} 天前`;
}

/**
 * 账号列表请求路径：附带本机缓存过的 mid（浏览器 IndexedDB）。
 * 服务端据此认领"无归属"的旧会话（早期版本没有 userToken），
 * 避免设备令牌丢失后旧账号从列表中消失、无法切换。
 */
async function accountsApiPath(): Promise<string> {
  const mids = await cacheCachedMids();
  return mids.length ? `/api/auth/accounts?_mids=${mids.join(",")}` : "/api/auth/accounts";
}

type Account = {
  sid: string;
  uname: string;
  mid: number;
  face?: string;
  source: "qr" | "dev" | "server";
  updatedAt: string;
  /** 首次登录全量收益探测结果为空 → 判定为无收益/非持续开播主播，跳过后续全量探测 */
  noRevenue?: boolean;
};

type Snapshot = {
  source: "real";
  month: string;
  nextId: number;
  totalRecords: number;
  totalCoins: number;
  giftCatalog: Array<{
    giftName: string;
    giftImg: string;
    giftId: number;
    latestTimestamp: number;
  }>;
  records: Array<{
    id: number;
    gift_num: number;
    gift_name: string;
    gift_id: number;
    gift_img: string;
    ruid: number;
    r_uname: string;
    timestamp: number;
    totalCoins: number;
    giftNameKey: string;
    bag_desc: string;
    status_msg?: string;
  }>;
};

type CastleStat = {
  ruid: number;
  rname: string;
  totalCount: number;
  dates: Array<{ date: string; count: number }>;
};

type BlindBoxProfitResult = {
  blindBoxId: number;
  blindBoxName: string;
  blindBoxImg: string;
  blindPrice: number;
  totalSpent: number;
  totalEarned: number;
  profit: number;
  drawCount: number;
  recordCount: number;
  dateRange: { start: string; end: string } | null;
  anchors: Array<{ ruid: number; rname: string; count: number }>;
  filter: { ruid: number | null; dateRange: string };
  gifts: Array<{
    gift_id: number;
    gift_name: string;
    gift_img: string;
    unitPrice: number;
    count: number;
    totalValue: number;
  }>;
  castleStats: CastleStat[];
  castleGift: { gift_id: number; gift_name: string; gift_img: string; price: number } | null;
  /** 浏览器端本地筛选所需的一次性载荷（冷启动/刷新时随无筛选响应一起返回） */
  records?: BlindBoxCalcRecord[];
  /** ruid → 主播昵称 */
  anchorNames?: Record<number, string>;
  /** gift_id → 礼物名称/图标/单价 */
  giftMeta?: Record<number, BlindBoxGiftMeta>;
  /** 该盲盒的额外奖励礼物（包裹补充，成本 0） */
  rewardGifts?: BlindBoxRewardBagGift[];
};

type BlindBoxStats = BlindBoxProfitResult[];

type SynthesisGiftInfo = {
  gift_id: number;
  gift_name: string;
  gift_img: string;
  gift_price: number;
  count: number;
};

type SynthesisActivityStats = {
  id: string;
  type: string;
  name: string;
  icon?: string;
  profit: {
    totalSpent: number;
    totalEarned: number;
    profit: number;
    drawCount: number;
    replaceCount: number;
    synthesisCount: number;
    successCount: number;
    giftList: SynthesisGiftInfo[];
    anchors: Array<{ ruid: number; rname: string; totalSpent: number; totalEarned: number }>;
    detailedRecords: Array<{
      ruid: number;
      rname: string;
      gift_name: string;
      gift_price: number;
      gift_img: string;
      spent: number;
      profit: number;
      synthetic_result: number;
      date: string;
      synthetic_time: number;
    }>;
  };
};

type SynthesisStats = {
  historical: { totalSpent: number; totalEarned: number; profit: number; drawCount: number; replaceCount: number; synthesisCount: number; successCount: number; detailedRecords?: any[]; giftList?: any[]; anchorStats?: Array<{ ruid: number; rname: string; count: number; value: number; spent: number; profit: number }> };
  activities: SynthesisActivityStats[];
  tianxuanGifts?: { id: number; name: string }[];
  redPocketGifts?: { id: number; name: string }[];
};

type OtherGiftEntry = {
  gift_id: number;
  gift_name: string;
  gift_img: string;
  totalNum: number;
  totalValue: number;
  unitPrice: number;
};

type OtherStats = {
  giftStats: {
    gifts: OtherGiftEntry[];
    totalCount: number;
    totalValue: number;
    hasLuckyTitle: boolean;
  };
  dayStats: {
    totalDays: number;
    maxConsecutiveDays: number;
    maxConsecutiveStart: string;
    maxConsecutiveEnd: string;
    maxDaysInYear: number;
    maxDaysInYearRange: { start: string; end: string };
  };
  roomStats: Array<{
    ruid: number;
    rname: string;
    totalDays: number;
    maxConsecutiveDays: number;
    maxConsecutiveStart: string;
    maxConsecutiveEnd: string;
    maxDaysInYear: number;
    maxDaysInYearRange: { start: string; end: string };
  }>;
  dateRange: { start: string; end: string } | null;
  antiKill: {
    totalBattery: number;
    noSpendDays: number;
    over1000Days: number;
    value: number;
  };
};

type MonthlyData = {
  month: string;
  coins: number;
  count: number;
};

function formatProfit(coins: number) {
  const sign = coins >= 0 ? "+" : "";
  return `${sign}${coins}`;
}

function formatNum(n: number): string {
  return String(n);
}

function fixImageUrl(url: string): string {
  if (!url) return "";
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return url.replace("http://", "https://");
  return url;
}

function formatCoinsShort(coins: number): string {
  if (coins === 0) return "0";
  if (coins >= 10000) return `${(coins / 10000).toFixed(1)}万`;
  // 小于1万显示完整数位，去掉小数位（如 321.5 -> 321）
  return String(Math.floor(coins));
}

function formatDateShort(dateStr: string): string {
  // "2026-05-21 12:00:00" -> "2026.05.21"
  const d = dateStr.split(" ")[0];
  return d.replace(/-/g, ".");
}

function monthLabel(ym: string) {
  if (!ym || ym.length < 6) return ym;
  return ym.slice(0, 4) + "." + ym.slice(4, 6);
}

function GiftSaveModal({
  gifts,
  userName,
  dateRange,
  anchorName,
  anchorCount,
  onClose,
  selectedMonth,
  selectedDay,
  actualDateRange,
}: {
  gifts: Array<{ uid: string; gift_id: number; gift_name: string; gift_img: string; count: number; coins: number; displayCoins: number }>;
  userName: string;
  dateRange: string;
  anchorName: string;
  anchorCount: number;
  onClose: () => void;
  selectedMonth: string | null;
  selectedDay: number | null;
  actualDateRange: { start: string; end: string } | null;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const totalCount = gifts.reduce((s, g) => s + g.count, 0);
  const totalCoins = gifts.reduce((s, g) => s + g.displayCoins, 0);

  const datePartStr = selectedMonth
    ? `${selectedMonth.slice(0, 4)}.${selectedMonth.slice(4, 6)}${selectedDay !== null ? `.${String(selectedDay).padStart(2, "0")}` : ""}`
    : actualDateRange ? `${actualDateRange.start} ~ ${actualDateRange.end}` : dateRange;
  const anchorPartStr = anchorName !== "全部主播" ? ` ${anchorName}` : ` ${anchorCount} 位主播`;

  useEffect(() => {
    generateImage();
  }, []);

  async function generateImage() {
    setLoading(true);
    if (!cardRef.current) {
      setLoading(false);
      return;
    }
    try {
      const dataUrl = await toPng(cardRef.current, { backgroundColor: "#fff", pixelRatio: 2, cacheBust: true });
      setGeneratedImage(dataUrl);
    } catch (err) {
      console.error("生成图片失败:", err);
    } finally {
      setLoading(false);
    }
  }

  async function downloadImage() {
    if (!generatedImage) return;
    const res = await saveMobileOrDownload(generatedImage, `gift_list_${Date.now()}.png`);
    if (res === "fallback") showToast("未保存到相册，请长按上方图片保存");
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      {/* 隐藏的卡片用于生成图片 - 使用绝对定位移出视口而非display:none */}
      <div style={{ position: "absolute", left: "-9999px", top: "-9999px" }}>
        <div ref={cardRef} className="w-[320px] rounded-lg overflow-hidden shadow-2xl">
          {/* 海报头部 */}
          <div className="bg-gradient-to-br from-[#1f1c17] via-[#2d2a24] to-[#3d3a34] px-5 pt-6 pb-5 text-white">
            <div className="text-sm leading-relaxed text-white/80">
              {datePartStr}，<span className="font-bold text-white">{userName}</span> 给 <span className="font-bold text-white">{anchorPartStr}</span> 送出 <span className="font-bold text-white">{gifts.length}</span> 种共 <span className="font-bold text-white">{totalCount}</span> 个礼物，花费 <span className="font-bold text-white">{totalCoins}</span> 电池
            </div>
          </div>
          {/* 礼物网格 */}
          <div className="bg-white px-4 py-4">
            <div className="grid grid-cols-3 gap-x-2 gap-y-2">
              {gifts.slice(0, 59).map((g) => (
                // 左对齐（不加 justify-center）：图标固定在单元格左侧，各行列图标垂直对齐（与主播页礼物清单一致）
                <div key={g.uid} className="flex items-center gap-1.5 text-sm py-0.5">
                  {g.gift_img ? <img src={fixImageUrl(g.gift_img)} alt="" className="w-7 h-7 rounded flex-shrink-0" crossOrigin="anonymous" /> : <span className="text-[12px] text-black/50 truncate max-w-[55px] flex-shrink-0">{g.gift_name}</span>}
                  <span className="truncate text-black/70 text-sm">×{g.count}</span>
                </div>
              ))}
              {gifts.length > 59 && (
                <div className="flex items-center gap-1.5 text-sm py-0.5">
                  <span className="truncate text-black/40 text-sm">...</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-sm flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
        {/* 加载状态 */}
        {loading && (
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
            <p className="text-white text-sm">生成图片中...</p>
          </div>
        )}

        {/* 图片内容 */}
        {!loading && generatedImage && (
          <>
            <img src={generatedImage} alt="礼物清单" className="max-w-full max-h-[70vh] rounded-lg shadow-2xl mx-auto" />

            {/* 下方按钮区域 */}
            <div className="flex gap-2.5 mt-3 w-full justify-center">
              <button onClick={downloadImage} className="modal-action-btn modal-action-primary">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                </svg>
                {isMobileDevice() ? "保存到相册" : "下载图片"}
              </button>
              <button onClick={onClose} className="modal-action-btn modal-action-light">
                关闭
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// 主播城堡清单弹窗：点击心动盲盒礼品明细中的"主播清单"徽标打开。
// 样式参照主播页"粉丝城堡清单"（castle-modal-* 动画类全局共享）；
// 粉丝页城堡数据只有 日期+数量（无具体时刻），展开列为 序号/日期/周几/数量。
const CASTLE_WEEKDAY_CN = ["日", "一", "二", "三", "四", "五", "六"];
function CastleAnchorListModal({
  castleStats,
  castleGift,
  faces,
  onClose,
}: {
  castleStats: CastleStat[];
  castleGift: { gift_id: number; gift_name: string; gift_img: string; price: number } | null;
  faces: Record<number, string>;
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [closing, setClosing] = useState(false);
  const toggle = (ruid: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(ruid)) next.delete(ruid);
      else next.add(ruid);
      return next;
    });
  };
  const close = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(onClose, 180);
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm castle-modal-backdrop ${closing ? "closing" : ""}`}
      onClick={close}
    >
      <div
        className={`w-[88%] max-w-sm h-auto max-h-[78vh] my-8 flex flex-col rounded-2xl bg-white shadow-xl overflow-hidden castle-modal-panel ${closing ? "closing" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-black/10 flex items-center justify-between">
          <div className="font-bold text-base flex items-center gap-2">
            {castleGift?.gift_img && (
              <img src={fixImageUrl(castleGift.gift_img)} alt="" className="w-5 h-5 rounded" />
            )}
            主播城堡清单
          </div>
          <button onClick={close} className="w-7 h-7 rounded-full bg-black/5 hover:bg-black/10 text-black/60 text-lg leading-none flex items-center justify-center">✕</button>
        </div>
        <div className="overflow-y-auto">
          {castleStats.length === 0 ? (
            <div className="p-6 text-center text-sm text-black/40">暂无城堡记录</div>
          ) : (
            castleStats.map((castle) => {
              const isOpen = expanded.has(castle.ruid);
              return (
                <div key={castle.ruid} className="border-b border-black/5">
                  <button
                    onClick={() => toggle(castle.ruid)}
                    className="w-full px-4 py-2.5 flex items-center gap-2 hover:bg-black/[0.03] transition"
                  >
                    <span className={`text-[10px] text-black/50 transition-transform ${isOpen ? "rotate-90" : ""}`}>▶</span>
                    {faces[castle.ruid] ? (
                      <img src={fixImageUrl(faces[castle.ruid])} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0" />
                    ) : (
                      <div className="w-7 h-7 rounded-full bg-black/10 flex-shrink-0" />
                    )}
                    <span className="flex-1 text-left text-sm font-medium truncate">{castle.rname}</span>
                    <span className="text-xs font-medium text-black/75">{castle.totalCount}个</span>
                  </button>
                  {isOpen && (
                    <div className="px-6 pb-3">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="text-black/45 text-left">
                            <th className="py-1 pr-2 w-[12%]">序号</th>
                            <th className="py-1 pr-2 w-[34%]">日期</th>
                            <th className="py-1 pr-2 w-[22%]">周几</th>
                            <th className="py-1 w-[32%]">数量</th>
                          </tr>
                        </thead>
                        <tbody>
                          {castle.dates.map((d, i) => {
                            const weekday = CASTLE_WEEKDAY_CN[new Date(d.date.replace(/-/g, "/")).getDay()] ?? "";
                            return (
                              <tr key={i} className="border-t border-black/5">
                                <td className="py-1.5 pr-2 text-black/50">{i + 1}</td>
                                <td className="py-1.5 pr-2">{d.date.replace(/-/g, ".")}</td>
                                <td className="py-1.5 pr-2 text-black/65">{weekday}</td>
                                <td className="py-1.5">{d.count}个</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// B站 下载速率档位（req/s）：只保留两档，默认「快不稳」。
// 节拍器按 1000 / rate 毫秒发包，支持 1.5 这类小数速率。
const FETCH_RATE_PRESETS: Array<{ label: string; rate: number; hint: string }> = [
  { label: "稳但慢", rate: 1, hint: "更稳，最不容易被限流" },
  { label: "快不稳", rate: 1.5, hint: "更快，可能触发限流" },
];
const FETCH_RATE_OPTIONS = FETCH_RATE_PRESETS.map((p) => p.rate);

/** 工具卡片定义（帮助页「工具」与移到「粉丝」「主播」其他 tab 的卡片共用同一外观与点击逻辑） */
type ToolDef = { icon: string; title: string; desc: string; needsLogin: boolean };
const LIKE_TOOL: ToolDef = { icon: "/like.png", title: "助力主播 自动点赞", desc: "为关注主播自动批量点赞", needsLogin: true };
const LOTTERY_TOOL: ToolDef = { icon: "/tianxuan.png", title: "自动抢天选和红包", desc: "指定直播间，自动抢天选福袋和红包", needsLogin: true };
const BATCH_UNFOLLOW_TOOL: ToolDef = { icon: "👋", title: "批量取关", desc: "管理关注列表，批量取关今日/近期/非互粉等关注", needsLogin: true };
const FANS_CLEAN_TOOL: ToolDef = { icon: "🧹", title: "粉丝清理", desc: "管理粉丝列表，一键清理非互关粉丝或批量移除指定粉丝", needsLogin: true };
const MEDAL_CLEAN_TOOL: ToolDef = { icon: "/fans-icon.png", title: "粉丝牌清理", desc: "管理粉丝勋章，批量清理粉丝牌，不用读秒等待", needsLogin: true };
/** 粉丝牌「按等级选择」全量拉分页的安全上限（接口每页 10 条，即最多 1000 个粉丝牌） */
const MEDALS_MAX_PAGES = 100;
/** 关注列表全量拉分页的安全上限（接口每页 50 条，即最多 20000 个关注） */
const FOLLOWINGS_MAX_PAGES = 400;
/** 帮助页「数据补全丨数据备份丨数据导入」卡片开关（false = 已开放显示） */
const DATA_BACKUP_IMPORT_DISABLED = false;
const REVIVE_SHOT_TOOL: ToolDef = { icon: "📸", title: "复活曲截图", desc: "复活曲倒计时投屏 + 自动截图，直播多人局必备工具", needsLogin: false };
const MEDICAL_TOOL: ToolDef = { icon: "💊", title: "多人接力PK医药费", desc: "多人接力PK结算医药费，自动检测、发收与归档", needsLogin: false };
const YEAR_VIP_TOOL: ToolDef = { icon: "🎁", title: "年度大会员领B币换电池", desc: "领取年度会员每月赠送的5个B币，可分别开启自动领取与自动兑换。注意，兑换的是全部B币余额", needsLogin: true };

/** 年度大会员 B币 工具的本机配置（按 mid 持久化）：自动领取/自动兑换开关、最近一次兑换月份 */
const YEAR_VIP_CFG_PREFIX = "year-vip-bcoin:";
/** 当前月份键（YYYYMM），用于标记本月度是否已兑换（跨月自动重置） */
function currentMonthKey(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function loadYearVipConfig(mid: number): { autoClaim: boolean; autoExchange: boolean; exchangeMonth: string } {
  try {
    const raw = localStorage.getItem(`${YEAR_VIP_CFG_PREFIX}${mid}`);
    if (raw) {
      const o = JSON.parse(raw) as { autoClaim?: boolean; autoExchange?: boolean; exchangeMonth?: string };
      return {
        autoClaim: o.autoClaim !== false,
        autoExchange: o.autoExchange === true,
        exchangeMonth: typeof o.exchangeMonth === "string" ? o.exchangeMonth : "",
      };
    }
  } catch {
    // ignore
  }
  return { autoClaim: true, autoExchange: false, exchangeMonth: "" };
}
function saveYearVipConfig(
  mid: number,
  patch: { autoClaim?: boolean; autoExchange?: boolean; exchangeMonth?: string },
): void {
  try {
    localStorage.setItem(`${YEAR_VIP_CFG_PREFIX}${mid}`, JSON.stringify({ ...loadYearVipConfig(mid), ...patch }));
  } catch {
    // ignore
  }
}
/** 帮助页「工具」区保留的卡片 */
const HELP_TOOLS: ToolDef[] = [LIKE_TOOL, LOTTERY_TOOL];
/** 移到「粉丝」页「其他」tab（天选红包卡片上方）的卡片 */
const FANS_TOOLS: ToolDef[] = [BATCH_UNFOLLOW_TOOL, FANS_CLEAN_TOOL, MEDAL_CLEAN_TOOL];
/** 移到「主播」页「其他」tab（活动素材下载下方）的卡片 */
const ANCHOR_TOOLS: ToolDef[] = [REVIVE_SHOT_TOOL, MEDICAL_TOOL];

/** 工具卡片：帮助页工具网格与移动后的卡片共用（置灰项显示锁标） */
function ToolCard({
  icon,
  title,
  desc,
  disabled,
  onClick,
  highlight = false,
  compact = false,
}: {
  icon: string;
  title: string;
  desc: string;
  disabled: boolean;
  onClick: () => void;
  /** 绿色高亮边框（用于提示后台正在运行） */
  highlight?: boolean;
  /** 帮助页用：减小上下 padding，节省纵向空间（其他页面保持原样） */
  compact?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full rounded-xl border ${compact ? "px-4 py-2" : "px-4 py-3"} shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur text-left transition ${
        disabled
          ? "border-black/5 bg-gray-100/70 cursor-not-allowed opacity-60"
          : highlight
            ? "border-red-500 bg-red-50/60 ring-1 ring-red-500/40 shadow-[0_0_22px_rgba(239,68,68,0.4)]"
            : "border-black/10 bg-white/80 hover:border-black/20 hover:shadow-lg"
      }`}
    >
      <div className="flex items-center gap-3">
        {icon.endsWith(".png") ? (
          <img src={icon} alt={title} className={`h-9 w-9 object-contain ${disabled ? "grayscale opacity-50" : ""}`} />
        ) : (
          <span className={`text-3xl ${disabled ? "grayscale opacity-50" : ""}`}>{icon}</span>
        )}
        <div className="min-w-0">
          <h3 className="text-base font-bold">{title}</h3>
          <p className="mt-0.5 text-xs text-black/45">{highlight ? "后台运行中" : desc}</p>
        </div>
        {disabled ? (
          <svg className="w-4 h-4 text-black/30 ml-auto flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 10a6 6 0 00-12 0" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 10v6a2 2 0 002 2h8a2 2 0 002-2v-6" /></svg>
        ) : (
          <svg className="w-4 h-4 text-black/30 ml-auto flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
        )}
      </div>
    </button>
  );
}

/**
 * 抽奖入口卡片：帮助页与「主播」页「其他」tab 共用。
 * 两处打开的是同一抽奖页面、同一状态（服务器统一配置），只是两个入口。
 */
function LotteryEntryCard({
  oddsDenom,
  disabled,
  disabledText,
  onClick,
  compact = false,
}: {
  oddsDenom: number;
  disabled: boolean;
  disabledText: string;
  onClick: () => void;
  /** 帮助页用：减小上下 padding，节省纵向空间（其他页面保持原样） */
  compact?: boolean;
}) {
  const pad = compact ? "px-4 py-2" : "px-4 py-3";
  return (
    <button
      onClick={onClick}
      className={
        disabled
          ? `w-full rounded-xl border border-black/10 bg-white/50 ${pad} shadow-[0_20px_80px_rgba(31,28,23,0.04)] backdrop-blur text-left cursor-not-allowed opacity-50 grayscale`
          : `w-full rounded-xl border border-amber-200 bg-amber-50/80 ${pad} shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur text-left transition hover:border-amber-300 hover:shadow-lg`
      }
    >
      <div className="flex items-center gap-3">
        <span className={`text-3xl ${disabled ? "grayscale opacity-50" : ""}`}>🎟️</span>
        <div>
          <h3 className={disabled ? "text-base font-bold text-black/40" : "text-base font-bold text-amber-700"}>抽奖</h3>
          <p className={disabled ? "mt-0.5 text-xs text-black/30" : "mt-0.5 text-xs text-amber-600/60"}>
            {disabled ? disabledText : `中奖率 1/${oddsDenom}，奖品为一个月舰长，每人仅一次机会`}
          </p>
        </div>
        {disabled ? (
          <svg className="w-4 h-4 text-black/20 ml-auto flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 10a6 6 0 00-12 0" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 10v6a2 2 0 002 2h8a2 2 0 002-2v-6" /></svg>
        ) : (
          <svg className="w-4 h-4 text-amber-300 ml-auto flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
        )}
      </div>
    </button>
  );
}

export default function HomePage() {
  const [currentAccount, setCurrentAccount] = useState<Account | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  // 当前账号是否"本机登录"（仅本机登录账号持有 B站凭证，可更新数据）
  const [isLocalAccount, setIsLocalAccount] = useState(true);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefreshTime, setLastRefreshTime] = useState<string>("");
  const [blindBoxStats, setBlindBoxStats] = useState<BlindBoxStats | null>(null);
  const [synthesisStats, setSynthesisStats] = useState<SynthesisStats | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "blindbox" | "synthesis" | "other">("overview");
  const [otherStats, setOtherStats] = useState<OtherStats | null>(null);
  const [showStatsRules, setShowStatsRules] = useState(false);
  const [showGiftListRules, setShowGiftListRules] = useState(false);
  const [blindBoxFilters, setBlindBoxFilters] = useState<Record<number, { ruid: string; dateRange: string }>>({});
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [overviewAnchor, setOverviewAnchor] = useState<string>("");
  const [showGiftSaveModal, setShowGiftSaveModal] = useState(false);
  // 礼物清单搜索：选中的礼物名称（null=未选中，按月份/主播筛选显示）
  const [giftSearchName, setGiftSearchName] = useState<string | null>(null);
  // 首次获取消费/收益记录时的进度提示（text: 说明文字, ratio: 0~1 可选）
  const [fetchProgress, setFetchProgress] = useState<FetchProgress | null>(null);
  const [bubbleChartData, setBubbleChartData] = useState<{ items: BubbleItem[]; title: string; loading?: boolean; loadingText?: string } | null>(null);
  const [anchorFaces, setAnchorFaces] = useState<Record<number, string>>({});
  const [authError, setAuthError] = useState<string | null>(null);
  const [activeModule, setActiveModule] = useState<"revenue" | "anchor" | "screenshot" | "pending">("revenue");
  const [toolsPage, setToolsPage] = useState<"home" | "unfollow" | "fans" | "medal" | "screenshot" | "medical" | "like" | "lottery">("home");
  // 自动抢是否在后台运行（离开抢奖页面后仍继续，帮助页卡片据此显示绿色边框）
  const autoLotteryRunning = useAutoLotteryRunning();
  const [screenshotOpen, setScreenshotOpen] = useState(false);
  const [screenshotUrl, setScreenshotUrl] = useState<string>("");
  const [simulatorOpen, setSimulatorOpen] = useState(false);
  const [simHistory, setSimHistory] = useState<HistoryEntry[]>([]);
  const [simUidInput, setSimUidInput] = useState("");
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState("");
  const [simMuted, setSimMuted] = useState(false);
  // 挂载后从 localStorage 同步静音状态，避免 SSR/客户端首帧不一致触发 Hydration 报错
  useEffect(() => {
    try { setSimMuted(localStorage.getItem("sim_muted") === "true"); } catch {}
  }, []);
  const [currentStreamer, setCurrentStreamer] = useState<StreamerInfo | null>(null);
  const [realActivityModalOpen, setRealActivityModalOpen] = useState(false);
  /** 「合成」tab 的「模拟器」按钮：软件内全屏 iframe 打开 /moniqi */
  const [moniqiViewerOpen, setMoniqiViewerOpen] = useState(false);
  // 抽奖页面（帮助页入口卡片打开；登录账号可抽，服务器账号置灰）
  const [lotteryOpen, setLotteryOpen] = useState(false);
  // 打开抽奖页的入口来源（help=帮助页；anchor=「主播-其他」页）：仅主播状态下用于区分显示提醒还是抽奖按钮
  const [lotteryEntrySource, setLotteryEntrySource] = useState<"help" | "anchor">("help");
  // 服务器当前抽奖概率分母（admin 可改，卡片与抽奖页都显示服务器真实概率；未取到前用默认 20）
  const [lotteryOddsDenom, setLotteryOddsDenom] = useState(20);
  // 黑抽（真实合成活动）页面URL模板：从服务器公开配置读取；为空/未配置时卡片变灰不可点击
  const [realActivityUrl, setRealActivityUrl] = useState<string>("");
  // 饼图选中状态（移动端）：记录选中的扇形(chart+index)与点击位置，只有选中时才显示提示框
  const [pieActive, setPieActive] = useState<{ chart: "all" | "period"; index: number } | null>(null);
  const [pieTipPos, setPieTipPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  // 挂载标记：避免在渲染分支中直接使用 isMobileDevice() 造成 SSR/客户端不一致（Hydration 报错）。
  // 服务端与客户端首次渲染都按桌面处理，挂载后再按真实设备切换。
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // 应用外壳标记：globals.css 用 .app-shell 锁定 html/body 为实测视口高度。
  // 不依赖 :has()，避免部分安卓浏览器（内核较旧）不支持 :has() 时整条规则失效、
  // 底部再次露出页面背景色带。
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("app-shell");
    return () => root.classList.remove("app-shell");
  }, []);
  const pieIsMobile = mounted && isMobileDevice();

  // 加载模拟器历史记录
  const simHistoryInitOnce = useRef(false);
  useEffect(() => {
    if (simHistoryInitOnce.current) return;
    simHistoryInitOnce.current = true;
    setSimHistory(getHistory());
  }, []);

  // 加载服务器公开配置（含黑抽页面 URL 模板），失败则视为未配置（禁用黑抽入口）
  const publicConfigOnce = useRef(false);
  useEffect(() => {
    if (publicConfigOnce.current) return;
    publicConfigOnce.current = true;
    (async () => {
      try {
        const res = await dataFetch("/api/public-config", { cache: "no-store" });
        const data = await res.json();
        if (data.code === 0 && typeof data.data?.real_activity_url === "string") {
          setRealActivityUrl(data.data.real_activity_url);
        }
      } catch {
        // 忽略网络错误：realActivityUrl 保持空字符串 → 黑抽卡片变灰不可点击
      }
    })();
  }, []);

  // 加载服务器当前抽奖概率（admin 修改后所有平台一致；失败保持默认 20）
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await dataFetch("/api/lottery/config", { cache: "no-store" });
        const data = await res.json();
        if (alive && data.code === 0 && data.data?.config) {
          if (data.data.config.oddsDenom) setLotteryOddsDenom(data.data.config.oddsDenom);
        }
      } catch {
        // 忽略：抽奖卡片保持默认概率显示
      }
    })();
    return () => { alive = false; };
  }, []);

  // 进入模拟器（通过 UID 查询主播信息；uid=0 时不选主播，使用默认背景）
  const enterSimulator = useCallback(async (uid: number) => {
    if (!uid) {
      setCurrentStreamer(null);
      setSimulatorOpen(true);
      return;
    }
    setSimLoading(true);
    setSimError("");
    try {
      const info = await getStreamerInfoByUid(uid);
      setCurrentStreamer(info);
      setSimHistory(addHistory({ uid: info.uid, roomId: info.roomId, uname: info.uname, face: info.face }));
      setSimulatorOpen(true);
    } catch (e: any) {
      setSimError(e?.message || "获取主播信息失败");
    } finally {
      setSimLoading(false);
    }
  }, []);

  // 通过历史记录直接进入模拟器
  const enterSimulatorByHistory = useCallback((entry: HistoryEntry) => {
    setCurrentStreamer({
      uid: entry.uid,
      roomId: entry.roomId,
      uname: entry.uname,
      face: entry.face,
      liveStatus: 0,
      title: "",
    });
    setSimulatorOpen(true);
  }, []);

  // ===== 应用内返回栈（History API）：解决 系统返回键 不起效 =====
  // 本应用是"标签页式"SPA，模块切换只改 React 状态、不产生真实浏览器历史。
  // Tauri Android WebView 的返回键默认调用 history.back()（触发 popstate）、
  // iOS 无原生导航控制器（无左滑返回）。这里在每次切换模块/工具子页时 pushState
  // 记录一个应用内视图栈，系统返回键触发 popstate 时恢复上一个视图，栈空时回到根视图。
  const activeModuleRef = useRef(activeModule);
  const toolsPageRef = useRef(toolsPage);
  useEffect(() => { activeModuleRef.current = activeModule; }, [activeModule]);
  useEffect(() => { toolsPageRef.current = toolsPage; }, [toolsPage]);
  const navStackRef = useRef<Array<{ module: string; toolsPage: string }>>([]);
  // 工具子页的返回目标模块：从「粉丝」/「主播」页打开工具时记录来源模块，
  // 子页"返回"回到来源页（此前固定回"帮助"截图模块，从粉丝/主播页进入后会错误跳回帮助页）
  const toolSourceModuleRef = useRef<string>("screenshot");

  // 导航前调用：把当前视图压栈并 pushState，使系统返回键可触发 popstate 回退
  const pushView = useCallback((nextModule: string, nextToolsPage: string) => {
    navStackRef.current.push({ module: activeModuleRef.current, toolsPage: toolsPageRef.current });
    window.history.pushState({ __inApp: true }, "");
    // 直接更新状态（不重新触发 setActiveModule 里的 push）
    setActiveModule(nextModule as any);
    setToolsPage(nextToolsPage as any);
  }, []);

  // 栈空时拦截一次并提示"再按一次退出"（防止误触直接退出）
  const exitToastTimer = useRef<number | null>(null);
  const simulatorOpenRef = useRef(simulatorOpen);
  useEffect(() => { simulatorOpenRef.current = simulatorOpen; }, [simulatorOpen]);

  // 当模拟器打开时 push history 记录，使安卓返回键能触发 popstate 关闭模拟器
  useEffect(() => {
    if (simulatorOpen) {
      window.history.pushState({ __inApp: true }, "");
    }
  }, [simulatorOpen]);

  useEffect(() => {
    const onPopState = () => {
      // 先检查模拟器是否打开
      if (simulatorOpenRef.current) {
        setSimulatorOpen(false);
        return;
      }
      if (navStackRef.current.length > 0) {
        const prev = navStackRef.current.pop()!;
        setActiveModule(prev.module as any);
        setToolsPage(prev.toolsPage as any);
        return;
      }
      // 栈空：已回到根视图。拦截一次并提示，2 秒内再次按返回才真正退出
      if (exitToastTimer.current !== null) {
        window.clearTimeout(exitToastTimer.current);
        exitToastTimer.current = null;
        closeApp();
        return;
      }
      showToast("再按一次退出应用");
      // 重新压入一条历史记录，使下一次系统返回键仍触发 popstate（而非浏览器直接退出），
      // 以便我们能控制"第二次返回才退出"的时机。
      window.history.pushState({ __inApp: true }, "");
      exitToastTimer.current = window.setTimeout(() => {
        exitToastTimer.current = null;
      }, 2000);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // 登录页"取消登录"返回：跳回主页后恢复"帮助"模块
  useEffect(() => {
    const ret = sessionStorage.getItem("bili_live_return");
    if (ret) {
      sessionStorage.removeItem("bili_live_return");
      if (ret === "help") {
        setActiveModule("screenshot");
        setToolsPage("home");
      }
    }
  }, []);
  type FanItem = { mid: number; uname: string; face: string; attribute: number; mtime: number };
  const [fansList, setFansList] = useState<FanItem[]>([]);
  const [fansTotal, setFansTotal] = useState(0);
  const [fansLoading, setFansLoading] = useState(false);
  const [fansPn, setFansPn] = useState(1);
  const [fansHasMore, setFansHasMore] = useState(false);
  const [fansSelectMode, setFansSelectMode] = useState(false);
  const [fansSelected, setFansSelected] = useState<Set<number>>(new Set());
  const [fansRemoving, setFansRemoving] = useState(false);
  const [fansMsg, setFansMsg] = useState("");
  // 批量取关（自己的关注列表）
  type FollowingItem = { mid: number; uname: string; face: string; attribute: number; mtime: number };
  type FollowingOrder = "recent" | "attention";
  type UnfollowConfirmKind = "today" | "week" | "days" | "all" | "nonmutual" | "selected";
  const [followingsList, setFollowingsList] = useState<FollowingItem[]>([]);
  const [followingsTotal, setFollowingsTotal] = useState(0);
  const [followingsLoading, setFollowingsLoading] = useState(false);
  const [followingsPn, setFollowingsPn] = useState(1);
  const [followingsHasMore, setFollowingsHasMore] = useState(false);
  const [followingsOrder, setFollowingsOrder] = useState<FollowingOrder>("recent");
  const [followingsAll, setFollowingsAll] = useState<FollowingItem[] | null>(null);
  const [followingsSelectMode, setFollowingsSelectMode] = useState(false);
  const [followingsSelected, setFollowingsSelected] = useState<Set<number>>(new Set());
  const [followingsRemoving, setFollowingsRemoving] = useState(false);
  const [followingsMsg, setFollowingsMsg] = useState("");
  const [followingsBusyText, setFollowingsBusyText] = useState("");
  const [unfollowDaysInput, setUnfollowDaysInput] = useState("");
  const [unfollowConfirm, setUnfollowConfirm] = useState<{
    kind: UnfollowConfirmKind;
    days?: number;
    targets: number[];
  } | null>(null);
  // 年度大会员领取B币并兑换电池：领取步骤状态
  // unknown=待检查/暂不可领 claimable=可领取 claimed=本月度已领取 not_annual=非年度大会员
  const [yearVipStatus, setYearVipStatus] = useState<"unknown" | "claimable" | "claimed" | "not_annual">("unknown");
  // 是否为年度（及以上）大会员（由接口返回，决定「兑换」按钮是否可用）
  const [yearVipAnnual, setYearVipAnnual] = useState(false);
  // 兑换步骤：本月度是否已兑换（按 mid 持久化，跨月自动重置）
  const [yearVipExchanged, setYearVipExchanged] = useState(false);
  // 自动化开关：默认自动领取、不自动兑换；「自动兑换」仅在勾选「自动领取」后可点击
  const [yearVipAutoClaim, setYearVipAutoClaim] = useState(true);
  const [yearVipAutoExchange, setYearVipAutoExchange] = useState(false);
  // 冷启动自动执行成功后弹出的提醒内容（空表示不弹）
  const [yearVipAutoNotice, setYearVipAutoNotice] = useState("");
  const yearVipAutoRanRef = useRef<number | null>(null);
  // 助力主播 自动点赞：关注主播列表 + 每日点赞状态（每账号每天最多 5 位主播/5000 赞）
  const [likeList, setLikeList] = useState<LikeAnchor[]>([]);
  const [likeLoading, setLikeLoading] = useState(false);
  const [likeLiking, setLikeLiking] = useState(false);
  const [likedToday, setLikedToday] = useState<Set<number>>(new Set());
  // 切换账号时重载今日点赞状态（跨天自动重置）
  useEffect(() => {
    if (!currentAccount?.mid) { setLikedToday(new Set()); return; }
    setLikedToday(loadLikedAnchorsToday(currentAccount.mid));
  }, [currentAccount?.mid]);

  // 启动自动恢复展示模块：仅 Windows 桌面客户端（展示投屏不支持 Web/Android/iOS）。
  // 仍有需要弹幕监听的子模块开启时自动启动浏览器源服务并恢复弹幕监听
  // （autoStartDisplay 内部只执行一次，且自身再做平台校验）
  useEffect(() => {
    if (!currentAccount?.mid) return;
    import("@/lib/display/auto-start")
      .then(async (m) => {
        const { getPlatform, isWindowsDisplaySupported } = await import("@/lib/platform");
        const platform = await getPlatform().catch(() => null);
        if (!platform || !isWindowsDisplaySupported(platform)) return; // 非 Windows 不自动开画布/监听
        await m.autoStartDisplay(currentAccount.mid!, isLocalAccount);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentAccount?.mid]);

  // 切换账号时载入本机保存的自动领取/兑换配置，并按当前月份判断「本月度是否已兑换」
  useEffect(() => {
    const mid = currentAccount?.mid;
    if (!mid) {
      setYearVipAutoClaim(true);
      setYearVipAutoExchange(false);
      setYearVipExchanged(false);
      setYearVipAnnual(false);
      return;
    }
    const cfg = loadYearVipConfig(mid);
    setYearVipAutoClaim(cfg.autoClaim);
    setYearVipAutoExchange(cfg.autoExchange);
    setYearVipExchanged(cfg.exchangeMonth === currentMonthKey());
  }, [currentAccount?.mid]);

  // 冷启动自动检查年度大会员 B币 权益：仅本机登录的客户端执行。
  // 按本机配置依次自动领取（autoClaim）与自动兑换（autoExchange）；两者皆关时仅查询状态、无副作用。
  useEffect(() => {
    const mid = currentAccount?.mid;
    if (!mid || yearVipAutoRanRef.current === mid) return;
    if (currentAccount?.source === "server") return; // 服务器账号无登录凭证
    import("@/lib/platform")
      .then(async ({ getPlatform }) => {
        const platform = await getPlatform().catch(() => null);
        if (!platform || !platform.isNative) return; // 仅客户端自动执行
        yearVipAutoRanRef.current = mid;
        const cfg = loadYearVipConfig(mid);
        await runYearVipAuto(cfg.autoClaim, cfg.autoExchange);
      })
      .catch(() => {});
  }, [currentAccount?.mid, currentAccount?.source]);
  // 离线功能轻提示（短时间内自动消失）
  const [offlineToast, setOfflineToast] = useState("");
  const offlineToastTimer = useRef<number | null>(null);
  function showOfflineToast(msg: string) {
    setOfflineToast(msg);
    if (offlineToastTimer.current) window.clearTimeout(offlineToastTimer.current);
    offlineToastTimer.current = window.setTimeout(() => setOfflineToast(""), 2000);
  }
  // 重建账号数据库：删除 uid_<mid> 下所有数据文件，成功后刷新页面从空开始加载
  async function handleRebuildDatabase() {
    if (!isLoggedIn) {
      showToast("请先登录账号", "error");
      return;
    }
    setRebuildDbLoading(true);
    const midForLog = currentAccount?.mid ?? currentMidRef.current;
    clientLog("Rebuild", "用户确认重建数据", { mid: midForLog });
    try {
      const res = await accountApi.rebuildDatabase();
      clientLog("Rebuild", "重建接口返回", { mid: midForLog, code: res.code, message: res.message });
      if (res.code === 0) {
        showToast(res.message || "数据库已重建，即将重新加载...");
        setShowRebuildDbConfirm(false);
        // 清掉该账号的浏览器缓存，避免重建后重新加载仍秒显旧数据
        const mid = currentAccount?.mid ?? currentMidRef.current;
        if (mid) await cacheClearMid(mid);
        // 重建后必须重新全量拉取主播收益记录：置位登录探测标记（与扫码登录后一致），
        // 让 reload 后的首次收益拉取走 probe=true，从3年前重新全量获取。
        // 否则删光记录后（无 records、无 end_date 基线）冷启动路径会 skipPull，
        // 导致重建后不再重新获取主播收益记录。
        localStorage.setItem("bili_live_anchor_probe", "1");
        // 标记本次重新加载是"重建数据"：进入页面后直接显示初始化全屏遮罩，
        // 不再先闪一下中间态的"加载中..."（由 initLocalFirst 读取并在初始化完成后清除）
        try {
          sessionStorage.setItem("bili_live_init_overlay", "1");
        } catch {
          /* 隐私模式不可写时忽略 */
        }
        // 稍等片刻让 Toast 显示，然后重新加载页面从空数据启动初始化流程
        clientLog("Rebuild", "重建成功，1.2 秒后重新加载页面并重新全量拉取", { mid: midForLog });
        setTimeout(() => {
          window.location.reload();
        }, 1200);
      } else {
        showToast(res.message || "重建失败", "error");
      }
    } catch (err: any) {
      clientLog("Rebuild", "重建失败", { mid: midForLog, error: err?.message || String(err) });
      showToast(`重建失败: ${err?.message || String(err)}`, "error");
    } finally {
      setRebuildDbLoading(false);
    }
  }

  // ==================== 数据备份（消费记录 + 主播流水 + 3 年消费记录 Excel） ====================
  // B站只保留最近 1 年消费、3 年主播流水，超期就查不到，所以提供本地保存/导入。
  // 导入支持：JSON 备份文件；客服导出的最近 3 年消费记录 Excel（.xlsx）。
  function handleImportBackup() {
    if (backupBusy || !isLoggedIn) return;
    const acct = currentAccount;
    if (!acct) return;
    backupFileInputRef.current?.click();
  }

  /** 左侧提示面板第 5 步「导入」：打开本地文件选择框，选择客服导出的 .xlsx 消费记录 */
  function handleImportExcel() {
    if (backupBusy || !isLoggedIn) return;
    if (!currentAccount) return;
    excelFileInputRef.current?.click();
  }

  async function handleImportBackupFile(file: File) {
    if (backupBusy || !isLoggedIn) return;
    const acct = currentAccount;
    if (!acct) return;
    setBackupBusy("import");
    setBackupImportText("");
    try {
      const res = await importBackupFile(file, { mid: acct.mid, uname: acct.uname }, (text) =>
        setBackupImportText(text),
      );
      if (!res) return;
      if (res.history) {
        const h = res.history;
        showToast(
          h.added > 0
            ? `历史消费记录导入完成：新增 ${h.added} 条（共 ${h.totalRecords} 条，正常 ${h.normalRecords} / 合成过程 ${h.processRecords}）`
            : `历史消费记录已存在，本次没有新增（共 ${h.totalRecords} 条）`,
        );
      } else {
        showToast(
          `导入完成：消费记录新增 ${res.payAdded} 条（共 ${res.payTotal} 条），主播流水新增 ${res.giftAdded} 条（共 ${res.giftTotal} 条）`,
        );
      }
      try {
        await loadCachedQuick();
        await Promise.all([fetchStats(), fetchOtherStats()]);
        if (anchorRefreshRef.current) await anchorRefreshRef.current();
      } catch {
        // 刷新失败不影响导入结果
      }
    } finally {
      setBackupBusy("");
      setBackupImportText("");
    }
  }

  async function runSaveBackup(mid: number) {
    if (backupBusy) return;
    setBackupConfirmDate("");
    setBackupBusy("export");
    try {
      const ok = await downloadBackupFile();
      if (ok) setLastBackupSavedAt(mid);
    } finally {
      setBackupBusy("");
    }
  }

  function handleSaveBackup() {
    if (backupBusy || !isLoggedIn) return;
    const acct = currentAccount;
    if (!acct) return;
    const last = getLastBackupSavedAt(acct.mid);
    if (last && savedWithinOneYear(last)) {
      setBackupConfirmDate(formatBackupDate(last));
      return;
    }
    void runSaveBackup(acct.mid);
  }

  function handleConfirmSaveBackup() {
    const acct = currentAccount;
    if (!acct) return;
    void runSaveBackup(acct.mid);
  }

  // ==================== 应用更新 ====================
  // 检查更新（热更新 + 原生更新并行）。点击"检查更新"按钮触发。
  async function handleCheckUpdates() {
    // 手动检查：清除上一次"已是最新"短暂提示，回到"检查中"
    if (updateLatestFlashTimer.current) {
      clearTimeout(updateLatestFlashTimer.current);
      updateLatestFlashTimer.current = null;
    }
    setUpdateLatestFlash(false);
    setUpdateChecking(true);
    setUpdateError("");
    setUpdateResult(null);
    setUpdateToast("");
    setCanRestart(false);
    try {
      const result = await checkForUpdates();
      setUpdateResult(result);
      if (result.recommended === "none") {
        // 无可用更新：热更新和原生更新都无
        const native = result.native;
        if (native.checkFailed) {
          // 原生检查失败（网络/versions.json 拉不到等），不算"已是最新"
          // 如果同时热更新也失败或无，提示用户重试
          setUpdateError(`原生更新检查失败：${native.error || "网络错误"}，请稍后重试`);
        } else {
          // 无更新：按钮短暂显示"已是最新"（5s）后自动恢复为"检查更新"。
          // 不再额外弹"已是最新版本"提示（与按钮重复）。
          // （shellTooOld 例外：有前端更新但需更高 APP 版本，不显示"已是最新"）
          if (!result.hot.shellTooOld) {
            updateLatestFlashTimer.current = setTimeout(() => {
              setUpdateLatestFlash(false);
              updateLatestFlashTimer.current = null;
            }, 5000);
            setUpdateLatestFlash(true);
          }
        }
      } else {
        // 检查到更新：启动既有后台自动下载流程（原生静默下载安装包 / 热更新后台下载激活）
        startAutoUpdateFor(result);
      }
    } catch (err: any) {
      setUpdateError(`检查失败: ${err?.message || String(err)}`);
    } finally {
      setUpdateChecking(false);
    }
  }

  // 后台自动更新流程（冷启动与手动"检查更新"共用）：
  //  - 有原生更新 → 后台静默下载安装包（Windows=exe、Android=apk、iOS=ipa），
  //    下载就绪后卡片提示"点击重装"，不阻塞页面。
  //  - 无原生但有可用热更新 → 后台下载并激活，就绪后提示点击刷新生效
  //    （applyHotUpdate 对同一时刻的下载去重，用户点"点击刷新"只是复用这次下载）。
  function startAutoUpdateFor(result: UpdateCheckResult) {
    if (result.native.available && result.native.downloadUrl) {
      setNativeSilentDownloaded({ kind: "downloading", progress: 0, total: 0 });
      downloadNativeSilently(
        result.native.downloadUrl,
        (p) => {
          setNativeSilentDownloaded((s) =>
            s.kind === "downloading"
              ? { kind: "downloading", progress: p.downloaded, total: p.total }
              : s,
          );
        },
        result.native.serverVersion || "",
      )
        .then((dr) => {
          if (dr.status === "downloaded" && dr.platform && dr.filePath) {
            setNativeSilentDownloaded({
              kind: "ready",
              filePath: dr.filePath,
              platform: dr.platform,
              version: result.native.serverVersion || "",
            });
          } else {
            setNativeSilentDownloaded({ kind: "error", msg: dr.error || "下载失败" });
          }
        })
        .catch(() => setNativeSilentDownloaded({ kind: "error", msg: "下载失败" }));
    }
    if (!result.native.available && result.hot.available && !result.hot.shellTooOld) {
      applyHotUpdate((p) => setUpdateProgress(p))
        .then((r) => {
          if (r.status === "applied") setHotUpdateReady(true);
        })
        .catch(() => {})
        .finally(() => setUpdateProgress(null));
    }
  }

  // 应用更新（按推荐类型：原生更新优先，其次热更新）
  // onProgress 回调用于显示下载进度
  // 新流程（统一用户体验）：
  //   · 原生更新 = 后台静默下载安装包(带进度条) → 安装包"已就绪" → 点击按钮安装
  //                （移动端先弹防砖确认弹窗，桌面端直接原地替换重装）
  //   · 热更新   = 冷启动自动应用，或"立即生效"一步下载+激活+刷新（无需重启）
  async function handleApplyUpdate() {
    if (!updateResult) return;
    // 原生更新涉及手动安装（Android=系统安装器、iOS=Open In 自签工具、Windows=原地替换）。
    // 防砖确认弹窗只针对移动端；桌面端（Windows）原地替换无需提示，直接重装。
    if (updateResult.recommended === "native" || nativeSilentDownloaded.kind === "ready") {
      const platform =
        nativeSilentDownloaded.kind === "ready" ? nativeSilentDownloaded.platform : detectPlatform();
      if (platform === "windows") {
        await handleNativeConfirmInstall();
      } else {
        setShowNativeConfirm(true);
      }
      return;
    }
    // 热更新：一步下载+激活，reload 立即生效（无需重启）
    await handleActivateHotUpdate();
  }

  // 原生更新安装（移动端防砖弹窗点"确认安装"后执行；桌面端由 handleApplyUpdate 直接调用）
  async function handleNativeConfirmInstall() {
    if (!updateResult) return;
    setShowNativeConfirm(false);
    setUpdateApplying(true);
    setUpdateError("");
    setUpdateProgress(null);
    setUpdateToast("");
    setCanRestart(false);
    try {
      const { hot, native } = updateResult;
      // 已静默下载就绪 → 直接安装
      if (nativeSilentDownloaded.kind === "ready") {
        const r = await installDownloadedNative(
          nativeSilentDownloaded.platform,
          nativeSilentDownloaded.filePath,
          (p) => setUpdateProgress(p),
        );
        if (r.status === "installing") {
          setUpdateToast("正在安装，请稍候...");
        } else if (r.status === "openIn") {
          setUpdateToast("请在弹出的面板中选择自签工具覆盖安装");
        } else if (r.status === "cancelled") {
          // iOS 用户取消了分享面板，非错误，静默返回
        } else if (r.status === "error") {
          setUpdateError(r.error || "安装失败");
        }
        return;
      }
      // 未静默下载 → 一步下载+安装
      if (!native.downloadUrl) {
        setUpdateError("缺少下载地址，无法更新");
        return;
      }
      const r = await applyNativeUpdate(native.downloadUrl, (p) => setUpdateProgress(p), native.serverVersion || "");
      if (r.status === "installing") {
        // Windows: 原地替换+自动重启；Android: 系统安装器已弹出
        setUpdateToast(
          hot.available && !hot.shellTooOld
            ? "原生更新安装完成后，请重新检查更新以应用前端热更新"
            : "正在安装，请稍候...",
        );
      } else if (r.status === "openIn") {
        // iOS: Open In 面板已弹出，用户需选自签工具覆盖安装
        setUpdateToast("IPA 已下载，请在弹出的面板中选择自签工具覆盖安装");
      } else if (r.status === "cancelled") {
        // iOS 用户取消了分享面板，非错误，静默返回
      } else if (r.status === "error") {
        setUpdateError(r.error || "原生更新失败");
      }
    } catch (err: any) {
      setUpdateError(`更新失败: ${err?.message || String(err)}`);
    } finally {
      setUpdateApplying(false);
      setUpdateProgress(null);
    }
  }

  // 应用热更新（统一入口）：一步下载+激活（hotswap applyUpdate）。
  // 激活后 asset provider 立即切换到新 bundle，window.location.reload() 即加载新资源，
  // 无需重启进程（iOS/Android 同样生效）。
  async function handleActivateHotUpdate() {
    if (!updateResult) return;
    // 热更新已在后台激活完毕（冷启动后台已 applyHotUpdate），仅需刷新加载新资源
    if (hotUpdateReady) {
      window.location.reload();
      return;
    }
    // shellTooOld 保护：热更新有新版本但原生版本太低时，不应用
    if (updateResult.hot.shellTooOld) {
      setUpdateError(
        updateResult.native.available
          ? "热更新需要更高的 APP 版本，请先安装原生更新，然后可再应用热更新"
          : "热更新需要更高的 APP 版本，但服务器上暂无可用原生更新，请稍后重试",
      );
      return;
    }
    setUpdateApplying(true);
    setUpdateError("");
    setUpdateProgress(null);
    setUpdateToast("");
    setCanRestart(false);
    try {
      const r = await applyHotUpdate((p) => setUpdateProgress(p));
      if (r.status !== "applied") {
        setUpdateError(r.error || "热更新失败，请重试");
        return;
      }
      setUpdateToast(
        r.version
          ? `前端更新已生效（${formatHotUpdateVersion(r.version)}），即将刷新页面`
          : "前端更新已生效，即将刷新页面",
      );
      // asset provider 已切换，reload 立即加载新资源（无需重启进程）
      setTimeout(() => {
        window.location.reload();
      }, 800);
    } catch (err: any) {
      setUpdateError(`热更新失败: ${err?.message || String(err)}`);
    } finally {
      setUpdateApplying(false);
      setUpdateProgress(null);
    }
  }

  // 重启 APP（仅原生更新兜底：Android 冷拉起；iOS 无 API 需手动重开）。
  // Windows 原地替换由 helper 自动重启；热更新已改为 activate + reload（无需重启）。
  async function handleRestartApp() {
    const ok = await restartApp();
    if (!ok) {
      // 移动端无 relaunch API，提示用户手动关闭再打开
      setUpdateToast("请手动关闭 APP 后重新打开，新版本即可生效");
      setCanRestart(false);
    }
  }

  // 复活曲截图页内容托管在网站服务器上（会变动），在 APP 内以 iframe 打开，
  // 保留应用外壳与返回按钮，服务器不可达时显示自绘错误面板（而非浏览器报错页）。
  function openScreenshotPage() {
    // serverApiUrl：Tauri 返回服务器完整地址，Web 返回相对路径，自动适配
    setScreenshotUrl(serverApiUrl("/screenshot"));
    setScreenshotOpen(true);
  }
  // 版本号卡片连续点击 → admin 入口（点击10次），已使用过 admin 后再其他工具页显示入口卡片
  const [versionClickCount, setVersionClickCount] = useState(0);
  // 帮助页顶部公告（管理员在 admin 页编辑；为空则不显示公告卡片）
  const [helpAnnouncement, setHelpAnnouncement] = useState("");
  // 帮助页投票卡片（管理员在 admin 页编辑；visible=false 整卡不显示，enabled=false 只显示「不可参加」）
  const [voteCfg, setVoteCfg] = useState<{
    visible: boolean;
    enabled: boolean;
    title: string;
    description: string;
    yesText: string;
    noText: string;
  } | null>(null);
  // 当前用户是否已登录（决定投票按钮是否可用）
  const [voteLoggedIn, setVoteLoggedIn] = useState(false);
  // 当前用户已投选项（null=未投；重复投票即改票）
  const [voteMyChoice, setVoteMyChoice] = useState<"yes" | "no" | null>(null);
  // 赞成 / 反对 票数（服务端统计，投票后按返回值刷新）
  const [voteCounts, setVoteCounts] = useState<{ yes: number; no: number }>({ yes: 0, no: 0 });
  // 投票提交中（防重复点击）
  const [voteSubmitting, setVoteSubmitting] = useState(false);
  // 帮助页「常见问题」（管理员在 admin 页编辑；为空则不显示该卡片）
  const [helpFaq, setHelpFaq] = useState<{ q: string; a: string }[]>([]);
  // 帮助页反馈卡片的微信群二维码图片链接（管理员在 admin 页上传/替换；为空则回退 /feedback.jpg）
  const [wechatQrUrl, setWechatQrUrl] = useState("");
  // 点击反馈卡片二维码后放大弹窗
  const [wechatQrZoom, setWechatQrZoom] = useState(false);
  // 「主播」页「其他」tab「活动素材下载」素材（管理员在 admin 页编辑；为空则卡片显示空态）
  const [anchorMaterials, setAnchorMaterials] = useState<{ name: string; url: string }[]>([]);
  // 当前展开的常见问题索引（null=全部折叠）
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  // 帮助页「软件调试日志」卡片：桌面端展示本机日志（data/logs/client-*.log），
  // Web 端展示服务端 .data/logs 最新内容（复制上限 5000 字符）
  const [serverLogOpen, setServerLogOpen] = useState(false);
  const [serverLogText, setServerLogText] = useState("");
  // 是否已向服务端拉过日志（首次展开时加载，避免页面启动就读盘）
  const [serverLogLoaded, setServerLogLoaded] = useState(false);
  const [serverLogCopied, setServerLogCopied] = useState(false);
  // 刷新按钮进行中（防止重复点击，按钮显示「刷新中…」）
  const [serverLogRefreshing, setServerLogRefreshing] = useState(false);
  // 拉取管理者发布的帮助页公告与常见问题（公开配置接口 /api/config，APP 与 WEB 均可读取）
  useEffect(() => {
    let cancelled = false;
    dataFetch("/api/config", { cache: "no-store" })
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        const c = (json?.code === 0 ? json.data : null) as Record<string, unknown> | null;
        const v = c?.announcement;
        setHelpAnnouncement(typeof v === "string" ? v : "");
        const rawFaq = c?.faq;
        setHelpFaq(
          Array.isArray(rawFaq)
            ? rawFaq
                .map((f) => ({ q: String((f as Record<string, unknown>)?.q ?? ""), a: String((f as Record<string, unknown>)?.a ?? "") }))
                .filter((f) => f.q.trim())
            : [],
        );
        const rawMaterials = c?.anchor_activity_materials;
        setAnchorMaterials(
          Array.isArray(rawMaterials)
            ? rawMaterials
                .map((m) => ({ name: String((m as Record<string, unknown>)?.name ?? ""), url: String((m as Record<string, unknown>)?.url ?? "") }))
                .filter((m) => m.url.trim())
            : [],
        );
        const vQr = c?.wechat_qr_url;
        setWechatQrUrl(typeof vQr === "string" ? vQr.trim() : "");
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // 拉取帮助页投票卡片：配置 + 登录状态 + 已投选项 + 票数。
  // 身份参数：_sid 兜底 cookie；_mid 供 Tauri 端识别（本地登录不经过服务器，
  // 本地 sid 服务器不认识，跨源请求也不带 cookie），仅在本地已登录时携带。
  // 返回最新登录/选项快照：登录可能发生在页面挂载之后，投票前必须实时确认，不能只信挂载时的结果。
  const loadVoteState = useCallback(async (): Promise<{ loggedIn: boolean; myChoice: "yes" | "no" | null } | null> => {
    try {
      const params = new URLSearchParams();
      const sid = typeof window !== "undefined" ? localStorage.getItem("bili_live_sid") : null;
      if (sid) params.set("_sid", sid);
      const mid = currentAccountRef.current?.mid;
      if (mid) params.set("_mid", String(mid));
      const qs = params.toString();
      const res = await dataFetch(qs ? `/api/vote?${qs}` : "/api/vote", { cache: "no-store" });
      const json = await res.json();
      if (json?.code !== 0) return null;
      const d = (json.data ?? {}) as Record<string, unknown>;
      setVoteCfg({
        visible: d.visible === true,
        enabled: d.enabled === true,
        title: String(d.title ?? ""),
        description: String(d.description ?? ""),
        yesText: String(d.yesText ?? "") || "赞成",
        noText: String(d.noText ?? "") || "反对",
      });
      setVoteLoggedIn(d.loggedIn === true);
      const myChoice = d.myChoice === "yes" || d.myChoice === "no" ? d.myChoice : null;
      setVoteMyChoice(myChoice);
      setVoteCounts({ yes: Number(d.yesVotes) || 0, no: Number(d.noVotes) || 0 });
      return { loggedIn: d.loggedIn === true, myChoice };
    } catch {
      return null;
    }
  }, []);

  // 提交投票：先实时确认登录态，再提交；服务端按 mid 覆盖写，同一用户重复提交即改票
  const submitVote = useCallback(
    async (choice: "yes" | "no") => {
      if (!voteCfg || voteSubmitting) return;
      if (!voteCfg.enabled) {
        showToast("投票已关闭，不可参加");
        return;
      }
      setVoteSubmitting(true);
      try {
        // 投票前实时拉一次：登录可能发生在页面挂载之后，挂载时的快照可能过期
        const state = await loadVoteState();
        if (!state) {
          showToast("网络异常，请稍后重试", "error");
          return;
        }
        if (!state.loggedIn) {
          showToast("登录后才能参与投票");
          return;
        }
        const params = new URLSearchParams();
        const sid = typeof window !== "undefined" ? localStorage.getItem("bili_live_sid") : null;
        if (sid) params.set("_sid", sid);
        // Tauri 端按 mid 识别身份（本地登录不经过服务器，见 loadVoteState 注释）
        const mid = currentAccountRef.current?.mid;
        if (mid) params.set("_mid", String(mid));
        const qs = params.toString();
        const res = await dataFetch(qs ? `/api/vote?${qs}` : "/api/vote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choice }),
        });
        const json = await res.json().catch(() => null);
        if (json?.code === 0) {
          setVoteMyChoice(choice);
          const d = (json.data ?? {}) as Record<string, unknown>;
          setVoteCounts({ yes: Number(d.yesVotes) || 0, no: Number(d.noVotes) || 0 });
          showToast("投票成功，可随时更改选项");
        } else {
          showToast(json?.message || "投票失败", "error");
        }
      } catch {
        showToast("投票失败", "error");
      } finally {
        setVoteSubmitting(false);
      }
    },
    [voteCfg, voteSubmitting, loadVoteState],
  );
  // 「软件调试日志」：桌面端**只读本机日志**（客户端链路不经过服务端，
  // 服务端日志里可能是其他账号/其他链路的内容，不能拿到本机页面展示）；
  // Web 端页面与服务器同源，才读服务端日志
  const fetchDebugLogText = useCallback(async (): Promise<string> => {
    if (isTauri()) return await readLocalClientLog(5000);
    const res = await dataFetch("/api/server-log", { cache: "no-store" });
    const json = await res.json();
    return json?.code === 0 ? String(json?.data?.content ?? "") : "";
  }, []);
  const loadServerLog = useCallback(async () => {
    if (serverLogRefreshing) return;
    setServerLogRefreshing(true);
    try {
      const text = await fetchDebugLogText();
      if (text) {
        setServerLogText(text);
        setServerLogLoaded(true);
      }
    } catch {
      /* 读取失败保持原内容，不打断展示 */
    } finally {
      setServerLogRefreshing(false);
    }
  }, [serverLogRefreshing, fetchDebugLogText]);
  // 复制日志文件中最新的内容（重新拉取保证是最新，截断到 5000 字符上限）
  const copyServerLog = useCallback(async () => {
    let text = serverLogText;
    try {
      const fresh = await fetchDebugLogText();
      if (fresh) {
        text = fresh;
        setServerLogText(text);
        setServerLogLoaded(true);
      }
    } catch {
      /* 拉取失败时退回已展示的内容 */
    }
    if (!text) {
      showToast("暂无可复制的日志");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setServerLogCopied(true);
    } catch {
      showToast("复制失败，请手动选择复制", "error");
    }
  }, [serverLogText]);
  // 复制按钮反馈停留 1.5s 后自动复位（与弹幕调试日志卡片一致）
  useEffect(() => {
    if (!serverLogCopied) return;
    const t = setTimeout(() => setServerLogCopied(false), 1500);
    return () => clearTimeout(t);
  }, [serverLogCopied]);
  const [showAdminPwd, setShowAdminPwd] = useState(false);
  const [adminPwd, setAdminPwd] = useState("");
  const [adminPwdError, setAdminPwdError] = useState<string>("");
  const [adminUsed, setAdminUsed] = useState(false);
  // 重建数据库确认弹窗
  const [showRebuildDbConfirm, setShowRebuildDbConfirm] = useState(false);
  const [rebuildDbLoading, setRebuildDbLoading] = useState(false);
  /** 数据备份：保存/导入的忙碌状态 */
  const [backupBusy, setBackupBusy] = useState<"" | "export" | "import">("");
  /** 导入 Excel 历史消费记录时的进度提示文本 */
  const [backupImportText, setBackupImportText] = useState("");
  /** 隐藏的文件选择框（右侧「导入上面备份的数据」：JSON 备份文件） */
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  /** 隐藏的文件选择框（左侧提示面板第 5 步：客服导出的消费记录 Excel） */
  const excelFileInputRef = useRef<HTMLInputElement>(null);
  /** 是否显示「补全消费」5 步提示面板 */
  const [showPayHistoryGuide, setShowPayHistoryGuide] = useState(false);
  /** 距上次保存不足 1 年时的确认弹窗（存上次保存日期文本，空串表示不显示） */
  const [backupConfirmDate, setBackupConfirmDate] = useState("");
  // 帮助页「分享本软件」：复制成功后的短暂反馈（图标动画 + 文案切换）
  const [shareCopied, setShareCopied] = useState(false);
  // B站 下载速率（req/s）：初值用常量避免 SSR/首帧与持久化值不一致（挂载后再同步真实值）
  const [fetchRate, setFetchRateState] = useState(DEFAULT_FETCH_RATE);
  // 自定义档位输入框的文本（仅"自定义"被选中时显示）
  const [customRateText, setCustomRateText] = useState("");
  const [rateCustom, setRateCustom] = useState(false);
  // 同步持久化的 B站 下载速率（冷启动自动刷新也按该值走，见 anchor-gifts-client 的模块级速率）
  useEffect(() => {
    const saved = getFetchRate();
    setFetchRateState(saved);
    // 非预设档位（含小数自定义值）回显到"自定义"输入框
    if (!FETCH_RATE_OPTIONS.includes(saved)) {
      setRateCustom(true);
      setCustomRateText(String(saved));
    }
  }, []);
  // 应用下载速率：写入节拍器（后续所有 B站 请求即刻生效）并持久化
  function applyFetchRate(rate: number) {
    setFetchRate(rate);
    setFetchRateState(getFetchRate());
  }
  // 版本显示（V1.0.0 (2026-08-18) 格式）+ 应用更新相关
  const [versionDisplay, setVersionDisplay] = useState<VersionDisplay | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateApplying, setUpdateApplying] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{ downloaded: number; total: number } | null>(null);
  const [updateError, setUpdateError] = useState<string>("");
  const [updateToast, setUpdateToast] = useState<string>("");
  const [canRestart, setCanRestart] = useState(false);
  /** 手动"检查更新"未发现更新时，按钮短暂显示"已是最新"（5s）后自动恢复为"检查更新" */
  const [updateLatestFlash, setUpdateLatestFlash] = useState(false);
  const updateLatestFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 原生更新静默下载状态：统一UX，和热更新风格一致
   *  - none：没操作
   *  - downloading：正在后台下载 APK/IPA（进度在 nativeDownloadProgress）
   *  - ready：已下载就绪，等用户点按钮安装
   *  - error：下载失败，走回"立即更新"一步下载+安装
   */
  const [nativeSilentDownloaded, setNativeSilentDownloaded] = useState<
    | { kind: "none" }
    | { kind: "downloading"; progress: number; total: number }
    | {
        kind: "ready";
        filePath: string;
        platform: "windows" | "android" | "ios";
        version: string;
      }
    | { kind: "error"; msg: string }
  >({ kind: "none" });
  const notifyAppReadyCalled = useRef(false);
  /** 冷启动热更新已后台激活（asset provider 已切换，待用户点击刷新生效）。
   *  首页不阻塞：检查/下载/激活均在后台静默完成，完成后显示顶部提示条引导点击刷新。 */
  const [hotUpdateReady, setHotUpdateReady] = useState(false);
  const coldStartUpdateCalled = useRef(false);
  /** 原生更新防砖确认弹窗：点击安装前提示失败回退方案 */
  const [showNativeConfirm, setShowNativeConfirm] = useState(false);
  /** 粉丝牌「一键清理非舰粉丝牌」危险操作确认弹窗（删除大量粉丝牌不可逆，需二次确认） */
  const [showMedalCleanConfirm, setShowMedalCleanConfirm] = useState(false);
  /** 粉丝清理危险操作确认弹窗：''=关闭，"all"=一键清理全部，"nonmutual"=一键清理非互关 */
  const [fansCleanConfirm, setFansCleanConfirm] = useState<"" | "all" | "nonmutual">("");

  // 避免 SSR/客户端不一致：localStorage 只在客户端 useEffect 中读取，
  // 否则服务端渲染(false)与客户端首次渲染(true)不一致会触发 Hydration 报错，
  // 进而导致 React 重建组件树、iOS 上部分按钮失去响应。
  useEffect(() => {
    if (typeof window !== "undefined" && localStorage.getItem("bili_live_admin_used")) {
      setAdminUsed(true);
    }
  }, []);

  // 加载版本显示（V1.0.0 (2026-08-18) 格式）+ 通知热更新插件应用就绪。
  // notifyAppReady 必须 per-launch 调用一次：提交当前 bundle 为 last-known-good，
  // 否则下次启动会回滚。useRef 守卫避免 StrictMode Dev 双 mount 重复调用。
  useEffect(() => {
    if (notifyAppReadyCalled.current) return;
    notifyAppReadyCalled.current = true;
    getVersionDisplay().then(setVersionDisplay).catch(() => {});
    notifyAppReady().catch(() => {});
  }, []);

  // 点歌听插播自检：网易云的调试端口只能由客户端「启动参数」开启（桌面快捷方式已带端口），
  // 每次软件启动检查一遍；未就绪时打日志，点歌听卡片会显示对应提示。
  const insertProbeCalled = useRef(false);
  useEffect(() => {
    if (insertProbeCalled.current) return;
    insertProbeCalled.current = true;
    void (async () => {
      if (!isTauri()) return;
      const { probeInsertSupport } = await import("@/lib/song-request/queue");
      const r = await probeInsertSupport();
      if (r.ready) {
        console.info("[点歌听]网易云插播已就绪（CDP 调试端口可用）");
      } else {
        console.warn(
          "[点歌听]网易云插播未就绪：需以 --remote-debugging-port=19229 启动客户端（端口需避开 Windows 排除区间，9229 已被系统占用），插播会自动降级为 orpheus 协议",
        );
      }
    })();
  }, []);

  // 冷启动更新：首页渲染前先检查并应用热更新（先更新切换再显示首页，无闪烁）。
  //  - 有原生更新等待 → 不自动应用，首页照常显示，由原生更新卡片引导手动安装
  //  - 有热更新且满足条件 → 后台下载+激活（hotswap applyUpdate），然后 reload 加载新资源
  //  - 无更新 / 检查失败 / 超时 → 首页照常显示
  // 超时保护：10s 内检查不完、60s 内下载不完都直接放行首页，避免卡在启动画面。
  // useRef 守卫避免 StrictMode Dev 双 mount 重复执行。
  useEffect(() => {
    if (coldStartUpdateCalled.current) return;
    coldStartUpdateCalled.current = true;
    (async () => {
      // Web/开发模式：无热更新/原生更新机制，跳过后台更新检查
      if (!isTauri()) return;
      try {
        // 后台静默检查更新：不阻塞首页渲染（结果驱动更新卡片显示）
        // 30s：启动时 showBrowserCache/loadCachedQuick/fetchData 等并发网络请求会争抢带宽，
        // 10s 太短会导致检查被静默放弃 → 既不显示更新卡片、也不会触发后台自动下载。
        const result = await withTimeout(checkForUpdates(), 30000);
        setUpdateResult(result);
        // 与手动"检查更新"共用同一套后台自动下载流程（见 startAutoUpdateFor）：
        // 有原生更新则后台静默下载安装包，无原生但有热更新则后台下载并激活。
        startAutoUpdateFor(result);
      } catch {
        // 检查失败/超时：首页照常显示，用户可通过"检查更新"卡片手动重试
      }
    })();
  }, []);

  // 恢复上次成功的刷新时间（本地优先原则：静默后台同步完成后也会写入时间）
  useEffect(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("bili_live_last_refresh");
      if (saved) setLastRefreshTime(saved);
    }
  }, []);

  /** 记录刷新成功时间并持久化，供本次与下次打开显示 */
  function noteRefreshTime() {
    const t = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    setLastRefreshTime(t);
    try { localStorage.setItem("bili_live_last_refresh", t); } catch { /* ignore */ }
  }

  // 后台静默登录 admin：有已保存的密码则直接向服务器验证，无需弹窗；失败才弹窗
  function attemptAdminLogin() {
    const cred = localStorage.getItem("bili_live_admin_cred");
    if (cred) {
      const password = (() => {
        try {
          return atob(cred);
        } catch {
          return "";
        }
      })();
      serverPost<{ code: number; sid?: string }>("/api/admin/login", { password })
        .then((data) => {
          if (data?.code === 0) {
            if (data.sid) {
              try { localStorage.setItem("bili_live_admin_sid", data.sid); } catch { /* ignore */ }
            }
            // 静默登录成功，直接进入 admin，不显示登录框
            // 用本地路径（Tauri 静态导出需 .html 后缀）加载同源的 admin 页面，
            // 保证与首页共享 localStorage（跨源会导致密码/设备令牌/sid 读取失败，引发二次弹窗等连锁问题）。
            window.location.href = pageUrl("/admin");
          } else {
            // 密码已变更等原因导致自动登录失败，弹出模态框重新输入
            localStorage.removeItem("bili_live_admin_cred");
            setShowAdminPwd(true);
            setAdminPwdError("密码错误");
          }
        })
        .catch(() => {
          setShowAdminPwd(true);
          setAdminPwdError("无法连接服务器，请检查网络");
        });
    } else {
      // 首次使用，无已保存密码，弹出模态框输入
      setShowAdminPwd(true);
      setAdminPwdError("");
    }
  }

  async function handleAdminLogin() {
    try {
      const data = (await serverPost<{ code: number; message?: string; sid?: string }>(
        "/api/admin/login",
        { password: adminPwd },
      )) as any;
      if (data?.code === 0) {
        if (data.sid) {
          try { localStorage.setItem("bili_live_admin_sid", data.sid); } catch { /* ignore */ }
        }
        // 记住密码，下次自动静默登录
        localStorage.setItem("bili_live_admin_cred", btoa(adminPwd));
        localStorage.setItem("bili_live_admin_used", "1");
        setAdminUsed(true);
        setShowAdminPwd(false);
        setAdminPwd("");
        // 进入同源本地 admin 页面（Tauri 静态导出需 .html 后缀），与首页共享 localStorage
        window.location.href = pageUrl("/admin");
      } else {
        setAdminPwdError(data?.message || "密码错误");
      }
    } catch {
      setAdminPwdError("无法连接服务器，请检查网络");
    }
  }

  type MedalItem = {
    medal: { uid: number; target_id: number; medal_id: number; level: number; medal_name: string; intimacy: number; next_intimacy: number; today_feed: number; day_limit: number; is_lighted: number; guard_level: number; wearing_status: number; can_delete: boolean; medal_color_start: number; medal_color_end: number; medal_color_border: number };
    anchor_info: { nick_name: string; avatar: string };
    room_info: { room_id: number; living_status: number };
    uinfo_medal?: { score: number; guard_level: number };
    superscript?: { type: number; content: string } | null;
  };
  const [medalsList, setMedalsList] = useState<MedalItem[]>([]);
  const [medalsPage, setMedalsPage] = useState(1);
  const [medalsHasMore, setMedalsHasMore] = useState(false);
  const [medalsTotal, setMedalsTotal] = useState(0);
  const [medalsLoading, setMedalsLoading] = useState(false);
  const [medalsRemoving, setMedalsRemoving] = useState(false);
  const [medalsSelectMode, setMedalsSelectMode] = useState(false);
  const [medalsSelected, setMedalsSelected] = useState<Set<number>>(new Set());
  /** 按等级选择用的输入值（1-99）：选中「低于该等级」的粉丝牌 */
  const [medalLevelInput, setMedalLevelInput] = useState("");

  const [showCastleModal, setShowCastleModal] = useState(false);
  const [castleAnchorStats, setCastleAnchorStats] = useState<CastleStat[] | null>(null);
  const [selectedCastleGift, setSelectedCastleGift] = useState<{ gift_id: number; gift_name: string; gift_img: string; price: number } | null>(null);
  const [showHistoricalDebug, setShowHistoricalDebug] = useState(false);
  const [apiLoggedIn, setApiLoggedIn] = useState(false);
  // 后台同步中（刷新按钮显示三点动画）；首次使用无本地会话（直接扫码登录）
  const [syncing, setSyncing] = useState(false);
  const [isFirstTime, setIsFirstTime] = useState(false);
  // WEB 端浏览器缓存时间戳（>0 = 当前展示的是 IndexedDB 缓存、尚未与服务器同步）
  const [offlineCacheAt, setOfflineCacheAt] = useState(0);
  // 当前账号 mid 的同步引用：供异步回调写穿缓存（state 闭包可能滞后）
  const currentMidRef = useRef<number | null>(null);
  // 当前账号的同步引用：首次加载/手动刷新时 state 闭包仍是旧值，黑白榜上报必须读 ref
  const currentAccountRef = useRef<Account | null>(null);
  // 拉取帮助页投票卡片（挂载一次 + 登录态翻转后重拉）：
  // 挂载时 currentAccount 可能还没就绪，不重拉的话卡片会一直停留在「登录后才能参与投票」
  useEffect(() => {
    void loadVoteState();
  }, [loadVoteState, apiLoggedIn]);
  // 本次启动是否成功用浏览器缓存展示过数据（用于服务器不可达且无任何缓存时给出提示）
  const browserCacheHitRef = useRef(false);
  // 最近一次“无筛选”的盲盒响应（含原始记录与元数据）。
  // 切换主播/时间段筛选时直接用它本地重算，不再请求服务器（0 请求、无卡顿、无 B站 风控风险）。
  const blindBoxRawRef = useRef<BlindBoxStats | null>(null);
  // 在线状态（离线时使用本地缓存数据，并禁用需要联网的功能）
  const isOnline = useOnlineStatus();
  // 当前账号是否有直播间（是否为主播）：false 时"主播"页面显示客户端下载引导提示
  const [hasLiveRoom, setHasLiveRoom] = useState(false);
  // 直播间检测是否已完成（检测完成前不显示引导提示，避免真实主播闪一下提示）
  const [liveRoomChecked, setLiveRoomChecked] = useState(false);
  // 是否 WEB 端（null=挂载后未确认，false=已确认客户端，true=WEB）。WEB 端"主播"页恒显示下载引导提示。
  // 首帧为 null：收益模块以 `isWeb === false` 为挂载条件，保证 WEB 端从首帧起就不挂载、
  // 不发任何收益请求（若初值 false 会先挂载一帧并触发 fast 缓存读取再卸载）
  const [isWeb, setIsWeb] = useState<boolean | null>(null);
  useEffect(() => {
    setIsWeb(!("__TAURI_INTERNALS__" in window));
  }, []);

  // WEB 端（PWA）更新：Service Worker 在后台下载新版本，下载完成后弹横幅，由用户点击刷新生效。
  // 客户端仍走 updater.ts 的热更新/原生更新链路（isWeb=false 时该 hook 不注册任何东西）。
  const pwa = usePwaUpdate(isWeb === true);

  // WEB 端"主播"页面 / 客户端非主播账号显示的引导提示（结构化功能亮点）
  const ANCHOR_PROMO_FEATURES: Array<{ title: string; desc: string }> = [
    { title: "主播收益统计", desc: "每天、每月收到哪位粉丝的哪些礼物，多维度详细统计" },
    { title: "粉丝盲盒盈亏", desc: "查询粉丝最近 3 年的盲盒盈亏记录，粉丝可在直播间发弹幕互动查询" },
    { title: "大礼物补图录屏", desc: "大礼物补图片、模拟录屏、完整录屏，精彩时刻不错过" },
    { title: "进场特效动画", desc: "粉丝进场特效、进场动画，让直播间更特别" },
    { title: "直播间互动工具", desc: "礼物特效、送礼抽卡等小工具，直播间更有氛围" },
  ];
  // "主播"页面是否显示下载引导提示：WEB 端恒显示；客户端等直播间检测完成后、无直播间时显示
  const showAnchorPromo = isWeb || (liveRoomChecked && !hasLiveRoom);
  // 服务器账号（source=server）无登录凭证，需要登录的功能应禁用
  const serverAccount = currentAccount?.source === "server";
  // WEB 端不开放、仅 APP 可用的帮助页工具卡片（点击置灰卡片轻提示"只能在APP中使用"）
  const WEB_APP_ONLY_TOOLS = new Set([
    "助力主播 自动点赞",
    "自动抢天选和红包",
    "多人接力PK医药费",
  ]);
  // 默认隐藏的帮助页工具卡片：与"管理后台"入口同一触发方式（连击版本卡片 10 次），
  // 但无需 admin 密码（非机密信息，只是初始隐藏）。
  const HIDDEN_BY_DEFAULT_TOOLS = new Set([
    "助力主播 自动点赞",
    "自动抢天选和红包",
  ]);

  /** 工具卡片置灰判定：WEB 端仅 APP 可用 / 需要登录凭证但当前为服务器账号或离线 */
  const isToolDisabled = (tool: ToolDef) =>
    (isWeb && WEB_APP_ONLY_TOOLS.has(tool.title)) ||
    (tool.needsLogin && (serverAccount || !isOnline));

  /** 工具卡片点击统一入口：拦截提示 + 跳转到对应工具页（帮助页与移到其他页的卡片共用） */
  const runTool = (tool: ToolDef) => {
    if (isWeb && WEB_APP_ONLY_TOOLS.has(tool.title)) {
      showOfflineToast("只能在APP中使用");
      return;
    }
    if (tool.needsLogin && (serverAccount || !isOnline)) {
      showOfflineToast(
        serverAccount ? "该功能需要登录凭证，服务器账号无法使用" : "当前处于离线模式，无法使用此项功能",
      );
      return;
    }
    // 记录来源模块，供工具子页"返回"回到当前所在页
    toolSourceModuleRef.current = activeModule;
    if (tool.title === LIKE_TOOL.title) { pushView("screenshot", "like"); loadLikeAnchors(); }
    else if (tool.title === LOTTERY_TOOL.title) { pushView("screenshot", "lottery"); }
    else if (tool.title === BATCH_UNFOLLOW_TOOL.title) { pushView("screenshot", "unfollow"); resetFollowings(); loadFollowings(1, false, "recent"); }
    else if (tool.title === FANS_CLEAN_TOOL.title) { pushView("screenshot", "fans"); loadFans(1); }
    else if (tool.title === MEDAL_CLEAN_TOOL.title) { pushView("screenshot", "medal"); loadMedals(1); }
    else if (tool.title === MEDICAL_TOOL.title) { pushView("screenshot", "medical"); }
    else { openScreenshotPage(); }
  };

  /** 年度大会员B币卡片：状态派生（左=领取，右=兑换） */
  const yearVipDisabled = isToolDisabled(YEAR_VIP_TOOL);
  // 左键：仅负责「领取」，三态（非年度大会员 / 点击领取 / 本月度已领取）
  const yearVipClaimClickable = !yearVipDisabled && (yearVipStatus === "unknown" || yearVipStatus === "claimable");
  const yearVipClaimText: [string, string] =
    yearVipStatus === "not_annual" ? ["非年度", "大会员"]
    : yearVipStatus === "claimed" ? ["本月度", "已领取"]
    : ["点击", "领取"];
  const yearVipClaimClass = yearVipClaimClickable
    ? "bg-[#00a1d6] text-white hover:opacity-90 active:scale-95"
    : "bg-black/5 text-black/40 cursor-default";
  // 右键：仅负责「兑换」，两态（全部B币换成电池 / 本月度已兑换）
  const yearVipExchangeClickable = !yearVipDisabled && yearVipAnnual && !yearVipExchanged;
  const yearVipExchangeText: [string, string] = yearVipExchanged
    ? ["本月度", "已兑换"]
    : ["全部B币", "换成电池"];
  const yearVipExchangeClass = yearVipExchangeClickable
    ? "bg-[#00a1d6] text-white hover:opacity-90 active:scale-95"
    : "bg-black/5 text-black/40 cursor-default";

  /** 「粉丝」页「其他」tab（天选&红包卡片上方）：清理类工具卡片 + 年度大会员卡片 */
  const fansOtherTools = (
    <>
      {FANS_TOOLS.map((tool) => (
        <ToolCard
          key={tool.title}
          icon={tool.icon}
          title={tool.title}
          desc={tool.desc}
          disabled={isToolDisabled(tool)}
          onClick={() => runTool(tool)}
        />
      ))}
      {/* 年度大会员领取B币并换成电池：左侧圆形按钮负责「领取」、右侧负责「兑换」，各自下方带自动化复选框 */}
      <div className={`w-full rounded-xl border p-5 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur ${yearVipDisabled ? "border-black/5 bg-gray-100/70 opacity-60" : "border-black/10 bg-white/80"}`}>
        <div className="flex items-center gap-3">
          {/* 第一步：领取 */}
          <div className="flex flex-shrink-0 flex-col items-center gap-1.5">
            <button
              onClick={() => { if (yearVipClaimClickable) claimYearVip(false); }}
              disabled={!yearVipClaimClickable}
              className={`h-14 w-14 flex flex-col items-center justify-center rounded-full text-[11px] font-semibold leading-tight transition ${yearVipClaimClass}`}
            >
              <span>{yearVipClaimText[0]}</span>
              <span>{yearVipClaimText[1]}</span>
            </button>
            <label className={`flex items-center gap-1 text-[10px] ${yearVipDisabled ? "text-black/30" : "cursor-pointer text-black/55"}`}>
              <input
                type="checkbox"
                checked={yearVipAutoClaim}
                disabled={yearVipDisabled}
                onChange={(e) => toggleYearVipAutoClaim(e.target.checked)}
                className="h-3 w-3 accent-[#00a1d6]"
              />
              <span>自动领取</span>
            </label>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="text-base font-bold">{YEAR_VIP_TOOL.title}</h3>
              {yearVipDisabled && (
                <svg className="w-4 h-4 flex-shrink-0 text-black/30" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 10a6 6 0 00-12 0" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 10v6a2 2 0 002 2h8a2 2 0 002-2v-6" /></svg>
              )}
            </div>
            <p className="mt-0.5 text-xs text-black/45">{YEAR_VIP_TOOL.desc}</p>
          </div>
          {/* 第二步：兑换 */}
          <div className="flex flex-shrink-0 flex-col items-center gap-1.5">
            <button
              onClick={() => { if (yearVipExchangeClickable) exchangeYearVip(false); }}
              disabled={!yearVipExchangeClickable}
              className={`h-14 w-14 flex flex-col items-center justify-center rounded-full text-[11px] font-semibold leading-tight transition ${yearVipExchangeClass}`}
            >
              <span>{yearVipExchangeText[0]}</span>
              <span>{yearVipExchangeText[1]}</span>
            </button>
            <label className={`flex items-center gap-1 text-[10px] ${!yearVipAutoClaim || yearVipDisabled ? "text-black/30" : "cursor-pointer text-black/55"}`}>
              <input
                type="checkbox"
                checked={yearVipAutoExchange}
                disabled={!yearVipAutoClaim || yearVipDisabled}
                onChange={(e) => toggleYearVipAutoExchange(e.target.checked)}
                className="h-3 w-3 accent-[#00a1d6]"
              />
              <span>自动兑换</span>
            </label>
          </div>
        </div>
      </div>
    </>
  );

  /** 「粉丝」页「合成」tab、全站榜卡片下方的按钮行（两按钮平分横向空间）：
   *  左侧「活动模拟器」在软件内全屏打开 /moniqi（背景黄色与 moniqi 横幅一致）；
   *  右侧「合成黑抽·真实消费」进入真实活动页面（非模拟；服务器账号无登录凭证不可用）。 */
  const fansSynthesisTools = (
    <div className="flex w-full min-w-0 items-stretch gap-3">
      <button
        onClick={() => setMoniqiViewerOpen(true)}
        className="min-w-0 flex-1 rounded-xl border border-[#e8cb45] bg-[#f5d54a] px-5 py-3 text-base font-bold text-black/80 shadow-[0_20px_80px_rgba(31,28,23,0.08)] transition hover:brightness-95 hover:shadow-lg"
      >
        活动模拟器
      </button>
      <button
        onClick={() => {
          if (serverAccount) {
            showOfflineToast("该功能需要登录凭证，服务器账号无法使用");
            return;
          }
          setRealActivityModalOpen(true);
        }}
        disabled={!realActivityUrl}
        className={
          !realActivityUrl || serverAccount
            ? "min-w-0 flex-1 rounded-xl border border-black/10 bg-white/50 px-5 py-3 text-base font-bold text-black/40 shadow-[0_20px_80px_rgba(31,28,23,0.04)] backdrop-blur cursor-not-allowed opacity-50 grayscale"
            : "min-w-0 flex-1 rounded-xl border border-red-200 bg-red-50/80 px-5 py-3 text-base font-bold text-red-700 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur transition hover:border-red-300 hover:shadow-lg"
        }
      >
        黑抽 · 真实消费
      </button>
    </div>
  );

  // 本地优先：返回用户先快速显示本地缓存，再后台同步 B站；首次使用直接扫码登录
  const initOnceRef = useRef(false);
  // 启动流程是否已判定出「能否进入首页」（已跳登录页，或本地会话判定完成）。
  // 用于启动看门狗：网络/存储卡死时不能让页面永远停在「加载中...」。
  const initSettledRef = useRef(false);
  const [bootTimedOut, setBootTimedOut] = useState(false);
  useEffect(() => {
    if (initOnceRef.current) return;
    initOnceRef.current = true;
    void initLocalFirst();
    // 启动看门狗（20s）：仍未完成初始化 → 无 sid 直接去登录页；有 sid 给出提示与重新加载入口
    const timer = window.setTimeout(() => {
      if (initSettledRef.current) return;
      let hasSid = false;
      try {
        hasSid = !!localStorage.getItem("bili_live_sid");
      } catch {
        hasSid = false;
      }
      if (!hasSid) {
        window.location.replace(pageUrl("/login"));
        return;
      }
      setSyncing(false);
      setIsFirstTime(false);
      setLoading(false);
      setBootTimedOut(true);
      setAuthError("启动初始化超时，请检查网络后重试");
    }, 20000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 从浏览器缓存(IndexedDB)读取并展示某账号的全部业务数据（WEB 端离线/秒显用）。返回是否命中。 */
  async function loadMidCache(mid: number): Promise<boolean> {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) return false;
    const [snap, blindBox, synthesis, other] = await Promise.all([
      cacheGet<Snapshot>(cacheKeys.snapshot(mid)),
      cacheGet<BlindBoxStats>(cacheKeys.blindBox(mid)),
      cacheGet<SynthesisStats>(cacheKeys.synthesis(mid)),
      cacheGet<OtherStats>(cacheKeys.other(mid)),
    ]);
    let hit = false;
    if (snap?.data) {
      setSnapshot(snap.data);
      setOfflineCacheAt(snap.savedAt);
      hit = true;
    }
    if (blindBox?.data) {
      setBlindBoxStats(blindBox.data);
      // 缓存里带原始记录，离线/秒显时也能本地切筛选
      blindBoxRawRef.current = blindBox.data;
    }
    if (synthesis?.data) setSynthesisStats(synthesis.data);
    if (other?.data) setOtherStats(other.data);
    return hit;
  }

  /** WEB 端启动时先用浏览器缓存秒显（服务器不可达时也能看到上次的数据）。
   *  客户端数据在本地文件里，本身即权威，无需此步。 */
  async function showBrowserCache() {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) return;
    try {
      const last = await cacheGet<{ account: Account; isLocalAccount: boolean }>(cacheKeys.lastAccount);
      const acct = last?.data?.account;
      if (!acct?.mid) return;
      const accountsCached = await cacheGet<Account[]>(cacheKeys.accounts);
      if (accountsCached?.data) setAccounts(accountsCached.data);
      setCurrentAccount(acct);
      currentAccountRef.current = acct;
      setIsLocalAccount(!!last?.data?.isLocalAccount);
      currentMidRef.current = acct.mid;
      browserCacheHitRef.current = await loadMidCache(acct.mid);
    } catch {
      // 静默：缓存读取失败不影响正常流程
    }
  }

  async function initLocalFirst() {
    let hasSession = false;
    try {
      hasSession = typeof window !== "undefined" && !!localStorage.getItem("bili_live_sid");
    } catch {
      // 个别 WebView 存储受限时 localStorage 会抛异常：按首次使用处理，仍能进入登录页
      hasSession = false;
    }
    if (!hasSession) {
      // 首次使用：无本地会话 → 直接跳转扫码登录页，不显示任何数据/模拟数据
      initSettledRef.current = true;
      setIsFirstTime(true);
      setLoading(false);
      setApiLoggedIn(false);
      window.location.href = pageUrl("/login");
      return;
    }
    // 返回用户：先快速显示本地数据（不发 B站），再后台静默同步（不阻塞界面）
    // 扫码登录 / 重建数据后需要重新全量拉取：直接进入初始化全屏遮罩，
    // 不再先经过 RevenueModuleContent 的"加载中..."中间态。
    // 注意：重建会保留已导入的 3 年历史消费记录，因此本地可能已有历史快照，
    // 需在 loadCachedQuick 之后重新置位遮罩，保证全量在线数据拉取完成前不提前显示。
    let initOverlayPending = false;
    try {
      initOverlayPending = sessionStorage.getItem("bili_live_init_overlay") === "1";
    } catch {
      /* 隐私模式不可读时忽略 */
    }
    if (initOverlayPending) setIsFirstTime(true);
    setSyncing(true);
    setLoading(false);
    try {
      // WEB 端：先用浏览器缓存秒显，避免服务器不可达时白屏（客户端本地文件即数据源，无需此步）
      await showBrowserCache();
      const hasActiveSession = await loadCachedQuick();
      // loadCachedQuick 可能因保留了历史消费记录而把 isFirstTime 置为 false，
      // 初始化/重建流程下重新置位，直到 fetchData 全量拉取完成后在 finally 中关闭
      if (initOverlayPending) setIsFirstTime(true);
      // 本地有 sid 残留但实际会话已不存在（如用户删除/清空了数据文件夹后重启）：
      // 视为首次使用，清除残留 sid 并跳转扫码登录页，避免一直卡在"加载中"
      if (!hasActiveSession) {
        initSettledRef.current = true;
        localStorage.removeItem("bili_live_sid");
        setIsFirstTime(true);
        setApiLoggedIn(false);
        window.location.href = pageUrl("/login");
        return;
      }
      // 会话已判定：看门狗不再介入（后续全量拉取可能耗时较长，属于正常同步）
      initSettledRef.current = true;
      await fetchData(true); // background：仅刷新按钮动画，无阻塞遮罩
    } catch (err) {
      // 兜底：初始化异常不能让页面永远停在「加载中...」
      console.error("[initLocalFirst] 初始化失败:", err);
      setAuthError("初始化失败，请检查网络后重试");
    } finally {
      initSettledRef.current = true;
      setSyncing(false);
      // 初始化结束（含失败）：清掉一次性标记，后续正常重开不再进入初始化遮罩
      try {
        sessionStorage.removeItem("bili_live_init_overlay");
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 快速加载本地缓存（不发 B站），用于本地优先的即时显示。返回是否存在活动会话 */
  async function loadCachedQuick() {
    try {
      // 冷启动（完整页面加载只跑一次本函数）：附带 _profile_refresh=1 让服务端
      // 强制刷新一次昵称/头像；后续 fetchData 轮询不带该参数，不发任何请求。
      const accountsPath = await accountsApiPath();
      const accountsRefreshUrl =
        accountsPath + (accountsPath.includes("?") ? "&" : "?") + "_profile_refresh=1";
      const [accountsRes, snapshotRes, statusRes] = await Promise.all([
        dataFetch(accountsRefreshUrl, { cache: "no-store" }),
        dataFetch("/api/revenue/pay-record?fast=1", { cache: "no-store" }),
        dataFetch("/api/auth/status?_profile_refresh=1", { cache: "no-store" }),
      ]);
      const accountsData = await accountsRes.json();
      const snapshotData = await snapshotRes.json();
      const statusData = await statusRes.json();

      // 服务器不可达（dataFetch 在网络失败/超时统一返回 code=-1）：
      // 保留浏览器缓存的展示，不覆盖任何 state、也不清 sid 跳登录，由离线提示告知用户。
      if (accountsData?.code === -1 || snapshotData?.code === -1 || statusData?.code === -1) {
        // 连一份浏览器缓存都没有：给出可操作提示，避免空白页
        if (!browserCacheHitRef.current) setAuthError("无法连接服务器，请检查网络后稍后重试");
        return true;
      }

      setAuthError(null);
      // 已成功与服务器通信：不再是"浏览器缓存未同步"状态（即使服务器返回空数据）
      setOfflineCacheAt(0);

      const accountList: Account[] = accountsData.data?.accounts || [];
      setAccounts(accountList);
      let acct: Account | null = null;
      if (statusData.data?.loggedIn && statusData.data?.sid) {
        localStorage.setItem("bili_live_sid", statusData.data.sid);
        const matched = accountList.find((a) => a.sid === statusData.data.sid) || null;
        acct = {
          sid: statusData.data.sid,
          uname: statusData.data.uname,
          mid: statusData.data.mid,
          face: statusData.data.face || matched?.face || "",
          source: matched?.source || "qr",
          updatedAt: matched?.updatedAt || "",
          noRevenue: matched?.noRevenue,
        };
        setCurrentAccount(acct);
        currentAccountRef.current = acct;
        // 是否本机登录：accounts 仅返回本机登录账号（/api/auth/accounts 已按设备令牌过滤）
        setIsLocalAccount(!!matched);
        setApiLoggedIn(true);
        currentMidRef.current = acct.mid;
        // 写穿浏览器缓存：账号列表 + 当前账号，供下次离线秒显（WEB 端生效，客户端内部跳过）
        cacheSet(cacheKeys.accounts, accountList);
        cacheSet(cacheKeys.lastAccount, { account: acct, isLocalAccount: !!matched });
      } else if (statusData.data?.expired) {
        setApiLoggedIn(false);
      }
      if (snapshotData.data) {
        setSnapshot(snapshotData.data);
        // 无本地缓存：显示首次初始化提示
        setIsFirstTime(snapshotData.message === "empty cached");
        if (acct?.mid) cacheSet(cacheKeys.snapshot(acct.mid), snapshotData.data);
      }
      // 是否存在活动会话（会话被删除/数据文件夹被清除时返回 false）
      return Boolean(statusData.data?.loggedIn && statusData.data?.sid);
    } catch {
      // 忽略，fetchData 会处理；出错时保守按"有会话"处理，避免误跳登录
      return true;
    }
  }

  // 点击空白区域关闭统计规则弹窗
  const statsRulesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (statsRulesRef.current && !statsRulesRef.current.contains(e.target as Node)) {
        setShowStatsRules(false);
      }
    }
    if (showStatsRules) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showStatsRules]);

  // 点击空白区域关闭礼物清单规则弹窗
  const giftListRulesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (giftListRulesRef.current && !giftListRulesRef.current.contains(e.target as Node)) {
        setShowGiftListRules(false);
      }
    }
    if (showGiftListRules) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [showGiftListRules]);

  // 收益模块（AnchorDataModule）的 fetchData 注册引用，供页面统一刷新时调用（收益随页面一起更新）
  // 主播数据的更新触发只有两处（与粉丝数据完全一致）：
  //   ① 首次打开 APP：initLocalFirst → fetchData → finishRefresh → anchorRefreshRef.current()
  //   ② 点绿色环形按钮：refreshData → finishRefresh → anchorRefreshRef.current()
  // 切换标签栏（display:none / display:flex）不触发任何请求，仅展示已加载到 React state 中的数据
  const anchorRefreshRef = useRef<(() => Promise<void>) | null>(null);
  // 收益模块的「中止流水获取」回调（全屏进度遮罩上的中止按钮调用）
  const anchorAbortRef = useRef<(() => void) | null>(null);

  /** 检查当前账号是否有直播间（是否为主播）。仅客户端需要（WEB 端"主播"页恒显示引导提示，
   *  不依赖检测结果，也不发起任何探测请求）；查询出错（网络/接口异常）时视为有房，避免误判真实主播。
   *  若该账号曾在首次登录全量探测中被判定为无收益（noRevenue），同样按无房处理。 */
  const checkHasLiveRoom = useCallback(async () => {
    // WEB 端不探测直播间：直接按无房处理（showAnchorPromo 已由 isWeb 恒真显示下载引导提示），
    // 避免发起任何与主播身份相关的探测请求。
    // 用运行时同步检测而非 isWeb state：本函数可能在 state 尚未提交时被首跑（stale closure），
    // 直接检测 window 可靠且无水合问题（本函数只在客户端 effect/回调中执行）
    if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) {
      setHasLiveRoom(false);
      setLiveRoomChecked(true);
      return false;
    }
    if (!currentAccount?.mid) {
      setHasLiveRoom(false);
      setLiveRoomChecked(true);
      return false;
    }
    // 无收益标记（持久化）：视为无直播间，直接显示引导提示，无需再实时查房间
    if (currentAccount.noRevenue) {
      setHasLiveRoom(false);
      setLiveRoomChecked(true);
      return false;
    }
    try {
      const has = await checkAccountHasLiveRoom(currentAccount.mid);
      // 三态：true=有房，false=无房，null=查询失败（不确定）。
      // 不确定按有房处理，避免误判真实主播（与下方 catch 兜底、服务端 checkAnchorHasRoom 一致）。
      const hasRoom = has ?? true;
      setHasLiveRoom(hasRoom);
      return hasRoom;
    } catch {
      setHasLiveRoom(true);
      return true;
    } finally {
      setLiveRoomChecked(true);
    }
  }, [currentAccount?.mid, currentAccount?.noRevenue]);

  // 账号切换/变更时重新判断是否有直播间
  useEffect(() => {
    checkHasLiveRoom();
  }, [checkHasLiveRoom]);

  /** 刷新收尾：先让收益模块重新拉取，再统一上传本账号所有变化的数据（哈希判断，未变则跳过）。
   *  无直播间（非主播）的跳过由收益拉取内部（客户端 skipPull / 服务器 checkAnchorHasRoom）决定，
   *  此处必须无条件调用，避免因 hasLiveRoom state 尚未就绪（stale closure）而永远跳过导致"加载中"。
   *  WEB 端例外：完全不探测主播收益（即使该账号有收益也不获取）——"主播"页只显示下载引导提示。
   *  不发起探测就不会在客户端/服务器写入 noRevenue 标记，账号在客户端的后续收益探测不受影响。
   *  平台用运行时同步检测（非 isWeb state）：finishRefresh 可能被 useCallback([]) 闭包首版捕获（stale）。 */
  const finishRefresh = async () => {
    try {
      const isWebRuntime = typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window);
      if (!isWebRuntime && anchorRefreshRef.current) await anchorRefreshRef.current();
    } catch {
      // 收益拉取失败不阻塞其余流程
    }
    try {
      const platform = await getPlatform();
      // 上传改为后台静默执行（不 await）：备份上传不应阻塞刷新流程，
      // 避免大文件上传（如 32MB 的 pay-records.json）期间绿按钮长时间处于"刷新中"
      uploadAllUserData(platform);
    } catch {
      // 上传失败不影响本地展示
    }
  };

  async function fetchData(background = false) {
    // 后台同步（返回用户本地优先、或手动刷新）时不弹阻塞遮罩，仅走 syncing（刷新按钮三点动画）
    if (!background) setLoading(true);
    try {
      const [accountsRes, snapshotRes] = await Promise.all([
        dataFetch(await accountsApiPath(), { cache: "no-store" }),
        dataFetch("/api/revenue/pay-record", { cache: "no-store" }, (p) =>
          setFetchProgress({
            text: p.text,
            ratio: p.ratio,
            current: p.current,
            total: p.total,
            page: p.page,
          }),
        ),
      ]);

      const accountsData = await accountsRes.json();
      const snapshotData = await snapshotRes.json();

      // 服务器不可达：保留当前（可能来自浏览器缓存的）展示，不做任何覆盖，也不清 sid 跳登录
      if (accountsData?.code === -1 || snapshotData?.code === -1) return;

      setAccounts(accountsData.data?.accounts || []);
      // 已成功与服务器通信：清除"浏览器缓存未同步"标记
      setOfflineCacheAt(0);

      const statusRes = await dataFetch("/api/auth/status", { cache: "no-store" });
      const statusData = await statusRes.json();
      if (statusData.data?.loggedIn && statusData.data?.sid) {
        setApiLoggedIn(true);
        // 同步 localStorage，确保 admin 页据此标记当前激活用户
        localStorage.setItem("bili_live_sid", statusData.data.sid);
        // 当前账号优先用 status 返回的完整信息（即使该账号是服务器上的其他用户，也能正确显示昵称/头像）
        const matched = accountsData.data?.accounts?.find((a: Account) => a.sid === statusData.data?.sid) || null;
        const acct: Account = {
          sid: statusData.data.sid,
          uname: statusData.data.uname,
          mid: statusData.data.mid,
          face: statusData.data.face || matched?.face || "",
          source: matched?.source || "qr",
          updatedAt: matched?.updatedAt || "",
          noRevenue: matched?.noRevenue,
        };
        setCurrentAccount(acct);
        currentAccountRef.current = acct;
        currentMidRef.current = acct.mid;
        // 写穿浏览器缓存：账号列表 + 当前账号（WEB 端生效，客户端内部跳过）
        cacheSet(cacheKeys.accounts, accountsData.data?.accounts || []);
        cacheSet(cacheKeys.lastAccount, { account: acct, isLocalAccount: !!matched });
      } else if (statusData.data?.expired) {
        setApiLoggedIn(false);
        // B站凭证失效且刷新失败 → 需要重新登录
        await handleAuthExpired();
        setLoading(false);
        return;
      }

      if (snapshotData.message === "needs-relogin") {
        // B站凭证失效（pay-record-client 检测到 code=-101/3/"未登录"时返回此消息）
        // 这里不依赖 snapshotData.data（失效时无 data 字段），必须在 if (snapshotData.data) 之外判断
        await handleAuthExpired();
        setLoading(false);
        return;
      }

      if (snapshotData.data) {
        setSnapshot(snapshotData.data);
        setAuthError(null);
        // 写穿浏览器缓存（按当前账号 mid 隔离，切换账号不串号）
        const mid = statusData.data?.mid ?? currentMidRef.current;
        if (mid) cacheSet(cacheKeys.snapshot(mid), snapshotData.data);
        // 注意：这里不再提前 setIsFirstTime(false)。
        // 首次/重建初始化时，全屏遮罩需要延续到主播收益拉取完成，
        // 因此统一在 fetchData 的 finally 中关闭（见下方 finally）。
      }

      // 有真实数据时获取统计
      if (snapshotData.data?.source === "real") {
        await Promise.all([
          fetchStats(),
          fetchOtherStats(),
        ]);
        // 收益随页面一起拉取 + 统一上传本账号所有变化的数据
        await finishRefresh();
        // 后台静默同步成功也记录刷新时间（本地优先：打开即显示）
        noteRefreshTime();
      }
    } catch (error) {
      console.error("Failed to fetch data:", error);
    } finally {
      setLoading(false);
      setFetchProgress(null);
      // 首次/重建初始化：消费记录 + 主播收益全部拉取完成后才关闭全屏遮罩
      // （主播收益在 source==="real" 分支经 finishRefresh→anchorRefreshRef 同步 await 完成）
      setIsFirstTime(false);
    }
  }

  /** 用最近一次“无筛选”响应里的原始记录在本地重算盲盒统计（切换筛选 0 请求、无卡顿）。
   *  缺少原始记录（老缓存/结果为空对象）时返回 null，由调用方回退到服务器。 */
  function computeBlindBoxesLocally(
    base: BlindBoxStats,
    filters: Record<number, { ruid: string; dateRange: string }>,
  ): BlindBoxStats | null {
    if (!Array.isArray(base)) return null;
    const next: BlindBoxStats = [];
    for (const item of base) {
      if (!item.records || !item.giftMeta) return null;
      const f = filters[item.blindBoxId];
      next.push(computeBlindBoxFromRecords({
        blindBoxId: item.blindBoxId,
        records: item.records,
        anchorNames: item.anchorNames,
        giftMeta: item.giftMeta,
        blindPrice: item.blindPrice,
        blindBoxName: item.blindBoxName,
        blindBoxImg: item.blindBoxImg,
        filter: { ruid: f?.ruid ? Number(f.ruid) : null, dateRange: f?.dateRange ?? "all" },
        rewardGifts: item.rewardGifts,
      }));
    }
    return next;
  }

  /** 只重算一个盲盒：切换某张卡片的筛选时，避免整页所有盲盒一起重算 */
  function computeBlindBoxLocally(
    base: BlindBoxStats,
    blindBoxId: number,
    filter?: { ruid: string; dateRange: string },
  ): BlindBoxStats[number] | null {
    if (!Array.isArray(base)) return null;
    const item = base.find((i) => i.blindBoxId === blindBoxId);
    if (!item?.records || !item.giftMeta) return null;
    return computeBlindBoxFromRecords({
      blindBoxId: item.blindBoxId,
      records: item.records,
      anchorNames: item.anchorNames,
      giftMeta: item.giftMeta,
      blindPrice: item.blindPrice,
      blindBoxName: item.blindBoxName,
      blindBoxImg: item.blindBoxImg,
      filter: { ruid: filter?.ruid ? Number(filter.ruid) : null, dateRange: filter?.dateRange ?? "all" },
      rewardGifts: item.rewardGifts,
    });
  }

  async function fetchStats(filters?: Record<number, { ruid: string; dateRange: string }>, changedBoxId?: number) {
    try {
      // 构建盲盒统计请求URL（按盲盒ID分别传递筛选参数：ruid_32251=xxx, dateRange_32251=thisMonth）
      let blindBoxUrl = "/api/stats/blind-box";
      if (filters) {
        const params = new URLSearchParams();
        for (const [blindBoxId, f] of Object.entries(filters)) {
          if (f.ruid) params.append(`ruid_${blindBoxId}`, f.ruid);
          if (f.dateRange && f.dateRange !== "all") params.append(`dateRange_${blindBoxId}`, f.dateRange);
        }
        const qs = params.toString();
        if (qs) blindBoxUrl += `?${qs}`;
      }

      // 筛选（主播/时间段）变化：仅本地重算，不请求服务器、不触发 B站 拉取
      if (filters) {
        const base = blindBoxRawRef.current;
        if (changedBoxId != null) {
          const local = base ? computeBlindBoxLocally(base, changedBoxId, filters[changedBoxId]) : null;
          if (local) {
            setBlindBoxStats((prev) =>
              Array.isArray(prev)
                ? prev.map((item) => (item.blindBoxId === changedBoxId ? local : item))
                : prev,
            );
            return;
          }
        } else {
          const local = base ? computeBlindBoxesLocally(base, filters) : null;
          if (local) {
            setBlindBoxStats(local);
            return;
          }
        }
        // 兜底：本地尚无原始记录（数据未就绪）时才回退到服务器
        const blindBoxRes = await dataFetch(blindBoxUrl, { cache: "no-store" });
        const blindBoxData = await blindBoxRes.json();
        if (blindBoxData.message === "needs-relogin") {
          await handleAuthExpired();
          return;
        }
        if (blindBoxData.code === 0) {
          if (changedBoxId != null && Array.isArray(blindBoxData.data)) {
            const updated = blindBoxData.data.find((item: BlindBoxStats[number]) => item.blindBoxId === changedBoxId);
            if (updated) {
              setBlindBoxStats((prev) =>
                Array.isArray(prev)
                  ? prev.map((item) => (item.blindBoxId === changedBoxId ? updated : item))
                  : blindBoxData.data,
              );
              return;
            }
          }
          setBlindBoxStats(blindBoxData.data);
        }
        return;
      }

      // 发起请求前锁定账号：请求期间用户切换账号时，这批数据属于旧账号，
      // 不能再用「当前账号」的 ref 上报，否则会把 A 的数据写到 B 名下（跨账号串数据）。
      const midAtStart = currentMidRef.current;
      const acctAtStart = currentAccountRef.current;

      const [blindBoxRes, synthesisRes] = await Promise.all([
        dataFetch(blindBoxUrl, { cache: "no-store" }),
        dataFetch("/api/stats/synthesis", { cache: "no-store" }),
      ]);
      const [blindBoxData, synthesisData] = await Promise.all([
        blindBoxRes.json(),
        synthesisRes.json(),
      ]);
      // 检查是否需要重新登录
      if (blindBoxData.message === "needs-relogin" || synthesisData.message === "needs-relogin") {
        await handleAuthExpired();
        return;
      }
      if (blindBoxData.code === 0) {
        setBlindBoxStats(blindBoxData.data);
        // 保存未筛选的原始响应：之后切筛选全部本地重算
        blindBoxRawRef.current = Array.isArray(blindBoxData.data) ? blindBoxData.data : null;
        if (currentMidRef.current) cacheSet(cacheKeys.blindBox(currentMidRef.current), blindBoxData.data);
      }
      if (synthesisData.code === 0) {
        setSynthesisStats(synthesisData.data);
        if (currentMidRef.current) cacheSet(cacheKeys.synthesis(currentMidRef.current), synthesisData.data);
      }
      // 全站黑白榜：统计成功后上报当前账号的绝对值快照（静默、失败不影响主流程）
      // 使用「请求开始时锁定」的账号；若期间已切换账号则放弃本次上报，避免串号。
      const blindBoxOk = blindBoxData.code === 0;
      const synthesisOk = synthesisData.code === 0;
      if (
        (blindBoxOk || synthesisOk) &&
        midAtStart &&
        acctAtStart &&
        currentMidRef.current === midAtStart
      ) {
        void reportUserLeaderboard({
          uid: midAtStart,
          name: acctAtStart.uname,
          face: acctAtStart.face,
          blindBoxes: blindBoxOk && Array.isArray(blindBoxData.data) ? blindBoxData.data : [],
          synthesis: synthesisOk ? synthesisData.data : null,
        });
      }
    } catch {
      // stats may not be available yet
    }
  }

  const handleAnchorFilter = useCallback((blindBoxId: number, ruid: string) => {
    const newFilters = {
      ...blindBoxFilters,
      [blindBoxId]: { ruid, dateRange: blindBoxFilters[blindBoxId]?.dateRange ?? "all" },
    };
    setBlindBoxFilters(newFilters);
    return fetchStats(newFilters, blindBoxId);
  }, [blindBoxFilters]);

  const handleDateFilter = useCallback((blindBoxId: number, dateRange: string) => {
    const newFilters = {
      ...blindBoxFilters,
      [blindBoxId]: { ruid: blindBoxFilters[blindBoxId]?.ruid ?? "", dateRange },
    };
    setBlindBoxFilters(newFilters);
    return fetchStats(newFilters, blindBoxId);
  }, [blindBoxFilters]);

  async function fetchOtherStats() {
    try {
      const res = await dataFetch("/api/stats/other", { cache: "no-store" });
      const data = await res.json();
      if (data.message === "needs-relogin") {
        await handleAuthExpired();
        return;
      }
      if (data.code === 0 && data.data) {
        setOtherStats(data.data);
        if (currentMidRef.current) cacheSet(cacheKeys.other(currentMidRef.current), data.data);
      }
    } catch {
      // other stats may not be available
    }
  }

  async function openAnchorBubbleChart() {
    if (!snapshot) return;
    const anchors = overviewAnchors;
    if (anchors.length === 0) return;

    // 只取 top 300 用于显示和头像获取
    const topAnchors = anchors.slice(0, 300);

    // 立即打开模态框，显示加载状态
    // 天选礼物（显示当前登录用户名）用登录头像，其余用已缓存头像
    const isSelfAnchor = (a: { ruid: number; rname: string }) =>
      a.ruid === (currentAccount?.mid ?? -1);
    const selfFace = currentAccount?.face || "";
    const initialItems: BubbleItem[] = topAnchors.map(a => ({
      id: a.ruid,
      name: a.rname,
      value: a.coins,
      face: isSelfAnchor(a) ? selfFace : (anchorFaces[a.ruid] || ""),
    }));
    setBubbleChartData({ items: initialItems, title: "消费主播分布", loading: true, loadingText: "正在获取主播头像...请耐心等待" });

    // 找出还没有头像的uid（只针对top300）
    const missingUids = topAnchors.filter(a => !anchorFaces[a.ruid]).map(a => a.ruid);
    let faces = { ...anchorFaces };

    if (missingUids.length > 0) {
      try {
        const batchSize = 50;
        let successCount = 0;
        let failCount = 0;
        // 按批次并行请求（服务器端每个批次内部也有界并发），避免串行等待
        const batches: number[][] = [];
        for (let i = 0; i < missingUids.length; i += batchSize) {
          batches.push(missingUids.slice(i, i + batchSize));
        }
        await Promise.all(batches.map(async (batch) => {
          try {
            const res = await dataFetch(`/api/tools/user-info?uids=${batch.join(",")}`, { cache: "no-store" });
            const data = await res.json();
            if (data.code === 0 && data.data) {
              for (const [uidStr, info] of Object.entries(data.data)) {
                const face = (info as any).face || "";
                faces[Number(uidStr)] = face;
                if (face) successCount++; else failCount++;
              }
            } else {
              failCount += batch.length;
            }
          } catch {
            failCount += batch.length;
          }
        }));
        console.log("[AnchorBubble] 头像获取完成: 成功=" + successCount, "失败=" + failCount, "总计=" + missingUids.length);
        setAnchorFaces(faces);
      } catch (err) {
        console.error("获取主播头像失败:", err);
      }
    }

    const items: BubbleItem[] = topAnchors.map(a => ({
      id: a.ruid,
      name: a.rname,
      value: a.coins,
      face: isSelfAnchor(a) ? selfFace : (faces[a.ruid] || ""),
    }));

    setBubbleChartData({ items, title: "消费主播分布", loading: false });

    // 写入 received-anchors-list.json（主播数据页面使用）
    const anchorData: Record<string, { name: string; face: string }> = {};
    for (const a of topAnchors) {
      anchorData[a.ruid] = { name: a.rname, face: faces[a.ruid] || "" };
    }
    if (Object.keys(anchorData).length > 0) {
      dataFetch("/api/user-data/write", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "received-anchors-list", data: anchorData }),
      }).catch(() => {});
    }
  }

  // Stable ref-based callback for openAnchorBubbleChart to avoid React.memo re-renders
  const openAnchorBubbleChartRef = useRef(openAnchorBubbleChart);
  openAnchorBubbleChartRef.current = openAnchorBubbleChart;
  const openAnchorBubbleChartStable = useCallback(() => openAnchorBubbleChartRef.current(), []);

  /** 年度大会员 B币：仅查询领取状态与钱包余额（无副作用），并同步卡片 */
  async function loadYearVipStatus() {
    try {
      const res = await dataFetch("/api/tools/year-vip-bcoin?action=status", { cache: "no-store" });
      const data = await res.json();
      const d = data?.data;
      if (data?.code === 0 && d) {
        setYearVipAnnual(d.isYearVip !== false);
        setYearVipStatus(
          d.isYearVip === false ? "not_annual" : d.alreadyClaimed ? "claimed" : d.claimable ? "claimable" : "unknown",
        );
      } else {
        setYearVipStatus(d?.isYearVip === false ? "not_annual" : "unknown");
      }
    } catch {
      setYearVipStatus("unknown");
    }
  }

  /** 第一步：领取本月赠送的 B币（自动与手动共用，不再顺带兑换） */
  async function claimYearVip(auto = false) {
    try {
      const res = await dataFetch("/api/tools/year-vip-bcoin?action=claim", { method: "POST", cache: "no-store" });
      const data = await res.json();
      const msg: string = data?.message || "";
      const d = data?.data;
      if (data?.code === 0 && d) {
        setYearVipAnnual(d.isYearVip !== false);
        setYearVipStatus(
          d.isYearVip === false ? "not_annual" : d.claimed || d.alreadyClaimed ? "claimed" : "unknown",
        );
        if (d.claimed) {
          if (auto) setYearVipAutoNotice(msg);
          else showToast(msg);
        } else if (!auto) {
          showToast(msg);
        }
        return d.claimed;
      }
      if (!auto) showToast(msg || "领取失败", "error");
      return false;
    } catch {
      if (!auto) showToast("网络错误", "error");
      return false;
    }
  }

  /** 第二步：把钱包内全部 B币 兑换为电池（自动与手动共用）；成功后标记本月度已兑换 */
  async function exchangeYearVip(auto = false) {
    try {
      const res = await dataFetch("/api/tools/year-vip-bcoin?action=exchange", { method: "POST", cache: "no-store" });
      const data = await res.json();
      const msg: string = data?.message || "";
      const d = data?.data;
      if (data?.code === 0 && d) {
        setYearVipAnnual(d.isYearVip !== false);
        if (d.exchanged) {
          setYearVipExchanged(true);
          const mid = currentAccount?.mid;
          if (mid) saveYearVipConfig(mid, { exchangeMonth: currentMonthKey() });
          if (auto) setYearVipAutoNotice(msg);
          else showToast(msg);
        } else if (!auto) {
          showToast(msg);
        }
        return d.exchanged;
      }
      if (!auto) showToast(msg || "兑换失败", "error");
      return false;
    } catch {
      if (!auto) showToast("网络错误", "error");
      return false;
    }
  }

  /** 冷启动自动流程：按本机配置依次自动领取、自动兑换；两者皆关时仅查询状态、无副作用 */
  async function runYearVipAuto(autoClaim: boolean, autoExchange: boolean) {
    if (!autoClaim && !autoExchange) {
      await loadYearVipStatus();
      return;
    }
    if (autoClaim) await claimYearVip(true);
    if (autoExchange) await exchangeYearVip(true);
  }

  /** 复选框「自动领取」：取消时同步取消「自动兑换」并持久化 */
  function toggleYearVipAutoClaim(v: boolean) {
    setYearVipAutoClaim(v);
    if (!v) setYearVipAutoExchange(false);
    const mid = currentAccount?.mid;
    if (mid) saveYearVipConfig(mid, { autoClaim: v, autoExchange: v ? yearVipAutoExchange : false });
  }

  /** 复选框「自动兑换」：持久化 */
  function toggleYearVipAutoExchange(v: boolean) {
    setYearVipAutoExchange(v);
    const mid = currentAccount?.mid;
    if (mid) saveYearVipConfig(mid, { autoExchange: v });
  }

  async function loadFans(pn: number, append = false) {
    setFansLoading(true);
    setFansMsg("");
    try {
      const res = await dataFetch(`/api/tools/fans?pn=${pn}&ps=50`, { cache: "no-store" });
      const data = await res.json();
      if (data.code === -101) {
        setFansMsg(data.message);
        return;
      }
      if (data.code === 0 && data.data) {
        const list: FanItem[] = data.data.list;
        setFansList((prev) => (append ? [...prev, ...list] : list));
        setFansTotal(data.data.total);
        setFansPn(pn);
        setFansHasMore(list.length === 50);
      } else {
        setFansMsg(data.message || "加载失败");
      }
    } catch {
      setFansMsg("网络错误");
    } finally {
      setFansLoading(false);
    }
  }

  function toggleFanSelect(mid: number) {
    setFansSelected((prev) => {
      const next = new Set(prev);
      if (next.has(mid)) next.delete(mid);
      else next.add(mid);
      return next;
    });
  }

  function toggleSelectAll() {
    if (fansSelected.size === fansList.length) {
      setFansSelected(new Set());
    } else {
      setFansSelected(new Set(fansList.map((f) => f.mid)));
    }
  }

  async function removeFans(fids: number[]) {
    if (fids.length === 0) return;
    setFansRemoving(true);
    setFansMsg("");
    try {
      const res = await dataFetch("/api/tools/remove-fan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fids }),
      });
      const data = await res.json();
      if (data.code === 0 && Array.isArray(data.data)) {
        const successFids = new Set<number>();
        const errors: string[] = [];
        for (const r of data.data) {
          if (r.success) {
            successFids.add(r.fid);
          } else {
            const name = fansList.find((f) => f.mid === r.fid)?.uname || String(r.fid);
            errors.push(`${name}: ${r.message}`);
          }
        }
        setFansList((prev) => prev.filter((f) => !successFids.has(f.mid)));
         setFansTotal((prev) => prev - successFids.size);
        setFansSelected(new Set());
        if (errors.length > 0) {
          setFansMsg(`已移除 ${successFids.size}/${fids.length}，失败: ${errors.slice(0, 3).join("; ")}${errors.length > 3 ? `等${errors.length}个` : ""}`);
        } else {
          setFansMsg(`已移除 ${successFids.size} 个粉丝`);
        }
      } else {
        setFansMsg(data.message || "操作失败");
      }
    } catch {
      setFansMsg("网络错误");
    } finally {
      setFansRemoving(false);
    }
  }

  // ===== 批量取关（关注列表） =====

  function resetFollowings() {
    setFollowingsOrder("recent");
    setFollowingsList([]);
    setFollowingsTotal(0);
    setFollowingsPn(1);
    setFollowingsHasMore(false);
    setFollowingsAll(null);
    setFollowingsSelectMode(false);
    setFollowingsSelected(new Set());
    setFollowingsMsg("");
    setFollowingsBusyText("");
    setUnfollowDaysInput("");
    setUnfollowConfirm(null);
  }

  async function loadFollowings(pn: number, append = false, order: FollowingOrder = followingsOrder) {
    setFollowingsLoading(true);
    if (!append) setFollowingsMsg("");
    try {
      const res = await dataFetch(`/api/tools/followings?pn=${pn}&ps=50&order=${order}`, { cache: "no-store" });
      const data = await res.json();
      if (data.code === -101) {
        setFollowingsMsg(data.message);
        return;
      }
      if (data.code === 0 && data.data) {
        const list: FollowingItem[] = data.data.list || [];
        setFollowingsList((prev) => (append ? [...prev, ...list] : list));
        setFollowingsTotal(data.data.total);
        setFollowingsPn(pn);
        setFollowingsHasMore(list.length === 50);
      } else {
        setFollowingsMsg(data.message || "加载失败");
      }
    } catch {
      setFollowingsMsg("网络错误");
    } finally {
      setFollowingsLoading(false);
    }
  }

  function refreshFollowings() {
    const order = followingsOrder;
    setFollowingsAll(null);
    setFollowingsSelectMode(false);
    setFollowingsSelected(new Set());
    setFollowingsMsg("");
    setUnfollowConfirm(null);
    loadFollowings(1, false, order);
  }

  function switchFollowingsOrder(order: FollowingOrder) {
    if (order === followingsOrder) return;
    if (followingsRemoving || followingsLoading || followingsBusyText) return;
    setFollowingsOrder(order);
    setFollowingsList([]);
    setFollowingsTotal(0);
    setFollowingsPn(1);
    setFollowingsHasMore(false);
    setFollowingsAll(null);
    setFollowingsSelectMode(false);
    setFollowingsSelected(new Set());
    setFollowingsMsg("");
    setUnfollowConfirm(null);
    loadFollowings(1, false, order);
  }

  function toggleFollowingSelect(mid: number) {
    setFollowingsSelected((prev) => {
      const next = new Set(prev);
      if (next.has(mid)) next.delete(mid);
      else next.add(mid);
      return next;
    });
  }

  /**
   * 拉取当前视图的全部关注（接口每页 50 条），用于「全选」和全量快捷操作。
   * 页间以 4 并发请求并按页序拼装，进度显示在工具栏；结果缓存到 followingsAll。
   */
  async function loadAllFollowings(order: FollowingOrder): Promise<FollowingItem[] | null> {
    if (followingsAll) return followingsAll;
    setFollowingsBusyText("正在加载全部关注列表...");
    let fatalMessage = "";
    try {
      const firstRes = await dataFetch(`/api/tools/followings?pn=1&ps=50&order=${order}`, { cache: "no-store" });
      const firstData = await firstRes.json();
      if (firstData.code !== 0 || !firstData.data) {
        setFollowingsMsg(firstData.message || "获取关注列表失败");
        return null;
      }
      const total = Number(firstData.data.total) || 0;
      const totalPages = Math.min(FOLLOWINGS_MAX_PAGES, Math.max(1, Math.ceil(total / 50)));
      const pages: FollowingItem[][] = [];
      pages[0] = firstData.data.list || [];
      if (totalPages > 1) {
        let nextPage = 2;
        let donePages = 1;
        setFollowingsBusyText(`正在加载全部关注列表 1/${totalPages}`);
        const worker = async () => {
          while (true) {
            const pn = nextPage++;
            if (pn > totalPages) break;
            let pageData: { code: number; message?: string; data?: { list?: FollowingItem[] } } | null = null;
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                if (attempt > 0) await new Promise((r) => setTimeout(r, 400));
                const res = await dataFetch(`/api/tools/followings?pn=${pn}&ps=50&order=${order}`, { cache: "no-store" });
                const data = await res.json();
                if (data.code === 0 && data.data) {
                  pageData = data;
                  break;
                }
                if (data.code === -101) {
                  fatalMessage = data.message || "登录凭证已失效";
                  throw new Error("fatal");
                }
              } catch (err) {
                if (err instanceof Error && err.message === "fatal") throw err;
              }
            }
            if (!pageData) throw new Error("page failed");
            pages[pn - 1] = pageData.data?.list || [];
            donePages++;
            setFollowingsBusyText(`正在加载全部关注列表 ${donePages}/${totalPages}`);
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, totalPages - 1) }, worker));
      }
      const all = pages.flat();
      setFollowingsAll(all);
      setFollowingsTotal(total || all.length);
      return all;
    } catch {
      setFollowingsMsg(fatalMessage || "加载全部关注列表失败，请重试");
      return null;
    } finally {
      setFollowingsBusyText("");
    }
  }

  async function toggleSelectAllFollowings() {
    if (followingsRemoving || followingsLoading || followingsBusyText) return;
    if (followingsAll && followingsAll.length > 0 && followingsSelected.size === followingsAll.length) {
      setFollowingsSelected(new Set());
      return;
    }
    const all = followingsAll ?? (await loadAllFollowings(followingsOrder));
    if (!all) return;
    setFollowingsSelected(new Set(all.map((f) => f.mid)));
  }

  /** 按关注时间阈值筛选（用「最近关注」倒序分页，到达阈值即可提前停止，无需拉全量） */
  async function collectFollowingsSince(threshold: number): Promise<FollowingItem[] | null> {
    setFollowingsBusyText("正在筛选关注列表...");
    try {
      const result: FollowingItem[] = [];
      for (let pn = 1; pn <= FOLLOWINGS_MAX_PAGES; pn++) {
        if (pn > 1) setFollowingsBusyText(`正在筛选关注列表... 第${pn}页`);
        const res = await dataFetch(`/api/tools/followings?pn=${pn}&ps=50&order=recent`, { cache: "no-store" });
        const data = await res.json();
        if (data.code !== 0 || !data.data) {
          setFollowingsMsg(data.message || "获取关注列表失败");
          return null;
        }
        const list: FollowingItem[] = data.data.list || [];
        for (const f of list) {
          if (f.mtime >= threshold) result.push(f);
        }
        // 列表按关注时间倒序，本页最后一条已早于阈值则后续页无需再取
        if (list.length < 50 || list[list.length - 1].mtime < threshold) break;
      }
      return result;
    } catch {
      setFollowingsMsg("网络错误");
      return null;
    } finally {
      setFollowingsBusyText("");
    }
  }

  async function prepareUnfollow(kind: UnfollowConfirmKind) {
    if (followingsRemoving || followingsLoading || followingsBusyText) return;
    setFollowingsMsg("");
    let targets: number[] = [];
    let days: number | undefined;

    if (kind === "selected") {
      targets = Array.from(followingsSelected);
    } else if (kind === "today" || kind === "week" || kind === "days") {
      if (kind === "today") {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        const list = await collectFollowingsSince(Math.floor(start.getTime() / 1000));
        if (!list) return;
        targets = list.map((f) => f.mid);
      } else if (kind === "week") {
        const list = await collectFollowingsSince(Math.floor((Date.now() - 7 * 24 * 3600 * 1000) / 1000));
        if (!list) return;
        targets = list.map((f) => f.mid);
      } else {
        const n = Number(unfollowDaysInput);
        if (!Number.isInteger(n) || n < 1) {
          setFollowingsMsg("请输入有效的天数");
          return;
        }
        days = n;
        const list = await collectFollowingsSince(Math.floor((Date.now() - n * 24 * 3600 * 1000) / 1000));
        if (!list) return;
        targets = list.map((f) => f.mid);
      }
    } else {
      const all = followingsAll ?? (await loadAllFollowings(followingsOrder));
      if (!all) return;
      if (kind === "all") {
        targets = all.map((f) => f.mid);
      } else {
        // attribute 6=互粉（bit 4 表示对方也关注了我），非互粉取未置位项
        targets = all.filter((f) => (f.attribute & 0x04) === 0).map((f) => f.mid);
      }
    }

    if (targets.length === 0) {
      setFollowingsMsg(kind === "today" ? "今日没有新关注的 UP" : "没有符合条件的关注");
      return;
    }
    setUnfollowConfirm({ kind, days, targets });
  }

  async function unfollowUsers(fids: number[]) {
    if (fids.length === 0) return;
    setFollowingsRemoving(true);
    setFollowingsBusyText(`正在取关 ${fids.length} 位 UP...`);
    setFollowingsMsg("");
    try {
      const res = await dataFetch("/api/tools/unfollow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fids }),
      });
      const data = await res.json();
      if (data.code === 0 && Array.isArray(data.data)) {
        const successFids = new Set<number>();
        const errors: string[] = [];
        const nameMap = new Map<number, string>();
        for (const f of followingsList) nameMap.set(f.mid, f.uname);
        for (const f of followingsAll || []) nameMap.set(f.mid, f.uname);
        for (const r of data.data) {
          if (r.success) {
            successFids.add(r.fid);
          } else {
            errors.push(`${nameMap.get(r.fid) || r.fid}: ${r.message}`);
          }
        }
        setFollowingsList((prev) => prev.filter((f) => !successFids.has(f.mid)));
        setFollowingsAll((prev) => (prev ? prev.filter((f) => !successFids.has(f.mid)) : prev));
        setFollowingsTotal((prev) => Math.max(0, prev - successFids.size));
        setFollowingsSelected(new Set());
        if (errors.length > 0) {
          setFollowingsMsg(
            `已取关 ${successFids.size}/${fids.length}，失败: ${errors.slice(0, 3).join("; ")}${errors.length > 3 ? `等${errors.length}个` : ""}`,
          );
        } else {
          setFollowingsMsg(`已取关 ${successFids.size} 位 UP`);
        }
      } else {
        setFollowingsMsg(data.message || "操作失败");
      }
    } catch {
      setFollowingsMsg("网络错误");
    } finally {
      setFollowingsRemoving(false);
      setFollowingsBusyText("");
    }
  }

  async function loadMedals(page: number, append = false) {
    setMedalsLoading(true);
    try {
      const res = await dataFetch(`/api/tools/medals?page=${page}`, { cache: "no-store" });
      const data = await res.json();
      if (data.code === 0 && data.data) {
        const allItems = [...(data.data.list || []), ...(data.data.special_list || [])];
        setMedalsList(append ? (prev) => [...prev, ...allItems] : allItems);
        setMedalsPage(page);
        setMedalsHasMore(data.data.page_info?.has_more || false);
        setMedalsTotal(data.data.total_number || 0);
      } else {
        showToast(data.message || "加载失败", "error");
      }
    } catch {
      showToast("网络错误", "error");
    } finally {
      setMedalsLoading(false);
    }
  }

  async function deleteMedal(medalId: number) {
    setMedalsRemoving(true);
    try {
      const res = await dataFetch("/api/tools/delete-medal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ medal_id: medalId }),
      });
      const data = await res.json();
      if (data.code === 0) {
        setMedalsList((prev) => prev.filter((m) => m.medal.medal_id !== medalId));
        setMedalsTotal((prev) => prev - 1);
      } else {
        showToast(`删除失败: ${data.message}`, "error");
      }
    } catch {
      showToast("网络错误", "error");
    } finally {
      setMedalsRemoving(false);
    }
  }

  function toggleMedalSelect(medalId: number) {
    setMedalsSelected((prev) => {
      const next = new Set(prev);
      if (next.has(medalId)) next.delete(medalId);
      else next.add(medalId);
      return next;
    });
  }

  async function removeSelectedMedals(ids?: number[]) {
    // ids 可显式传入（如「一键清理非舰粉丝牌」直接给出可删除列表），否则用当前勾选的粉丝牌。
    // 显式传入避免 setState 后立即调用读到旧 state（闭包过期）导致一次清理无效。
    const targets = ids ?? Array.from(medalsSelected);
    if (targets.length === 0) return;
    setMedalsRemoving(true);
    let success = 0;
    let failed = 0;
    for (const medalId of targets) {
      try {
        const res = await dataFetch("/api/tools/delete-medal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ medal_id: medalId }),
        });
        const data = await res.json();
        if (data.code === 0) {
          setMedalsList((prev) => prev.filter((m) => m.medal.medal_id !== medalId));
          setMedalsTotal((prev) => prev - 1);
          success++;
        } else {
          failed++;
        }
      } catch {
        failed++;
      }
    }
    showToast(`已删除 ${success}/${targets.length}${failed > 0 ? `，失败 ${failed}` : ""}`, failed > 0 ? "error" : "info");
    setMedalsSelected(new Set());
    setMedalsSelectMode(false);
    setMedalsRemoving(false);
  }

  /**
   * 拉取全部分页的粉丝牌（接口每页 10 条）：用于「按等级选择」需覆盖全部而非仅已加载页。
   * 循环到 has_more=false 或达到安全上限，结果同时写回 medalsList（列表变为全量、可查看），
   * 并返回全量数组供调用方立即筛选（避免读到未更新的 state）。
   */
  async function loadAllMedals(): Promise<MedalItem[]> {
    setMedalsLoading(true);
    let acc: MedalItem[] = [];
    try {
      let page = 1;
      let hasMore = true;
      while (hasMore && page <= MEDALS_MAX_PAGES) {
        const res = await dataFetch(`/api/tools/medals?page=${page}`, { cache: "no-store" });
        const data = await res.json();
        if (data.code !== 0 || !data.data) break;
        acc = [...acc, ...(data.data.list || []), ...(data.data.special_list || [])];
        hasMore = !!data.data.page_info?.has_more;
        page++;
      }
      setMedalsList(acc);
      setMedalsPage(page - 1);
      setMedalsHasMore(false);
      setMedalsTotal(acc.length);
    } catch {
      showToast("网络错误", "error");
    } finally {
      setMedalsLoading(false);
    }
    return acc;
  }

  /** 按等级选择：选中全部粉丝牌中「可删除且等级 < 输入值」的项（输入需为 1-99 的整数） */
  async function selectMedalsBelowLevel() {
    const n = Number(medalLevelInput);
    if (!Number.isInteger(n) || n < 1 || n > 99) return; // 非法输入直接不执行
    const all = await loadAllMedals();
    const ids = all.filter((i) => i.medal.can_delete && i.medal.level < n).map((i) => i.medal.medal_id);
    setMedalsSelected(new Set(ids));
  }

  // ===== 助力主播 自动点赞 =====
  async function loadLikeAnchors() {
    setLikeLoading(true);
    try {
      const list = await fetchFollowingAnchors();
      setLikeList(list);
      if (currentAccount?.mid) setLikedToday(loadLikedAnchorsToday(currentAccount.mid));
    } catch (err) {
      setLikeList([]);
      showToast(err instanceof Error ? err.message : "获取关注列表失败", "error");
    } finally {
      setLikeLoading(false);
    }
  }

  async function likeOne(anchor: LikeAnchor) {
    if (likeLiking) return;
    const mid = currentAccount?.mid;
    if (!mid) { showToast("未登录，无法点赞", "error"); return; }
    if (likedToday.has(anchor.uid)) { showToast("该主播今日已点过 1000 赞"); return; }
    if (likedToday.size >= DAILY_ANCHOR_LIMIT) { showToast("今日点赞已达上限（5 位主播）"); return; }
    setLikeLiking(true);
    try {
      showToast(`正在为 ${anchor.uname} 点赞...`);
      const r = await likeAnchors(
        [{ uid: anchor.uid, roomid: anchor.roomid }],
        (done, total) => showToast(`正在为 ${anchor.uname} 点赞 ${done}/${total}...`),
      );
      if (r.code === 0) {
        markAnchorLikedToday(mid, anchor.uid);
        setLikedToday(loadLikedAnchorsToday(mid));
        showToast(r.message || "点赞成功");
      } else {
        showToast(r.message || "点赞失败", "error");
      }
    } catch {
      showToast("点赞失败，请检查网络", "error");
    } finally {
      setLikeLiking(false);
    }
  }

  const refreshData = useCallback(async () => {
    setSyncing(true);
    // 手动刷新不是首次初始化，确保不弹阻塞遮罩
    setIsFirstTime(false);
    setAuthError(null);
    try {
      const snapshotRes = await dataFetch("/api/revenue/pay-record?refresh=true", { cache: "no-store" });
      const snapshotData = await snapshotRes.json();
      if (snapshotData.data) {
        setSnapshot(snapshotData.data);
        // 根据 message 判断数据来源
        if (snapshotData.message === "needs-relogin") {
          await handleAuthExpired();
          return;
        } else if (snapshotData.message === "cached snapshot") {
          setAuthError("B站请求失败，当前显示的是历史缓存数据。");
        }
      }
      if (snapshotData.data?.source === "real") {
        await Promise.all([
          fetchStats(),
          fetchOtherStats(),
        ]);
        // 收益随页面一起拉取 + 统一上传本账号所有变化的数据
        await finishRefresh();
        // ④ 全局"刷新数据"按钮联动：后台强制刷新本地礼物/特效数据（Tauri 本地化数据仓，跳过 TTL）
        getPlatform()
          .then((p) => {
            if (p.isNative) return refreshGiftData(p);
          })
          .catch(() => {});
      }
    } catch (error) {
      console.error("Failed to refresh data:", error);
      setAuthError("网络请求失败，请检查网络连接后重试。");
    } finally {
      setSyncing(false);
      noteRefreshTime();
    }
  }, []);

  /**
   * 服务器账号（source=server）刷新：从自建服务器重新拉取该账号数据，覆盖本机 uid_<mid> 本地缓存。
   * 服务器账号本机无 B站 登录凭证，无法增量更新，只能整体从服务器重载。
   */
  const reloadServerData = useCallback(async () => {
    if (!currentAccount?.mid) return;
    setSyncing(true);
    setAuthError(null);
    try {
      const platform = await getPlatform();
      // Web 端：没有本地数据文件，所有数据本来就由服务器路由按当前会话实时返回，
      // 重新拉取即可（不能走下面的落盘逻辑，浏览器没有文件系统）。
      if (!platform.isNative) {
        await fetchData(true);
        noteRefreshTime();
        showToast("已从服务器重新加载数据");
        return;
      }
      // 服务器账号数据属于敏感数据，仅管理员可读取：
      // 携带本地已保存的 admin_sid（管理员在管理后台登录后写入 localStorage），
      // 服务器通过 getAdminSid 校验，跨源（Tauri）下 query 参数可正常传递。
      const adminSid = typeof window !== "undefined" ? localStorage.getItem("bili_live_admin_sid") : null;
      const res = await fetch(
        `${serverApiUrl("/api/server-data")}?mid=${currentAccount.mid}&admin_sid=${encodeURIComponent(adminSid ?? "")}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok || data.code !== 0) {
        setAuthError(
          res.status === 403
            ? "无权限读取服务器数据：请先在管理后台登录后再试。"
            : "从服务器重新加载失败: " + (data.message || "未知错误"),
        );
        return;
      }
      const files = data.data?.files ?? {};
      const fileNames = Object.keys(files);
      if (fileNames.length === 0) {
        setAuthError("服务器暂无该账号数据，无法重新加载。");
        return;
      }
      // 覆盖本机 uid_<mid> 数据文件
      const dir = `${await platform.getDataDir()}/uid_${currentAccount.mid}`;
      await platform.mkdir(dir);
      for (const name of fileNames) {
        await platform.writeFile(`${dir}/${name}`, files[name]);
      }
      // 一并覆盖全局盲盒信息（名称/单价/爆出礼物对照表）
      if (data.data?.blindboxInfo && typeof data.data.blindboxInfo === "object") {
        const bbDir = `${await platform.getDataDir()}/blindbox_info`;
        await platform.mkdir(bbDir);
        for (const [id, info] of Object.entries(data.data.blindboxInfo as Record<string, unknown>)) {
          if (!/^\d+$/.test(id)) continue;
          await platform.writeFile(`${bbDir}/${id}.json`, JSON.stringify(info, null, 2));
        }
      }
      showToast("已从服务器重新加载数据");
      // 覆盖本地缓存后重新读取本地快照与统计
      await loadCachedQuick();
      await fetchData(true);
      noteRefreshTime();
    } catch (err) {
      console.error("reloadServerData error:", err);
      setAuthError("从服务器重新加载失败，请检查网络连接。");
    } finally {
      setSyncing(false);
    }
  }, [currentAccount, loadCachedQuick, fetchData]);

  /** 刷新入口：服务器账号从服务器重载，本机账号走 B站 增量刷新 */
  const handleRefresh = useCallback(async () => {
    // 每次刷新先复检是否有直播间：账号新开直播后，点刷新可立即显示"主播"相关页面
    await checkHasLiveRoom();
    if (currentAccount?.source === "server") {
      await reloadServerData();
    } else {
      await refreshData();
    }
  }, [currentAccount, reloadServerData, refreshData, checkHasLiveRoom]);

  /** 从账号列表移除：仅删除登录态会话，不删用户数据；重新扫码登录即可恢复 */
  async function removeAccountFromList(sid: string) {
    try {
      const res = await dataFetch(`/api/auth/accounts?sid=${encodeURIComponent(sid)}`, { method: "DELETE" });
      const data = await res.json();
      if (data.code === 0) {
        const next = accounts.filter((a) => a.sid !== sid);
        setAccounts(next);
        // 写穿浏览器缓存，避免下次启动短暂显示已删除账号
        cacheSet(cacheKeys.accounts, next);
      }
    } catch (error) {
      console.error("Failed to remove account:", error);
    }
  }

  async function switchAccount(sid: string) {
    try {
      const res = await dataFetch("/api/auth/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sid }),
      });
      const data = await res.json();
      if (data.code !== 0) {
        // 以前这里是静默失败，用户会以为"点了没反应/不能切换"，必须给出提示
        showToast(data.message || "切换账号失败，请稍后重试");
        return;
      }
      localStorage.setItem("bili_live_sid", sid);
      // 账号切换留痕：排查"切过去为什么数据不对/登录态变了"时的时间点
      clientLog("Account", "切换账号", {
        sidPrefix: sid.slice(0, 8),
        target: accounts.find((a) => a.sid === sid)?.uname ?? "",
      });
      // 切换账号：先清空上一账号的内存数据，避免目标账号数据到达前界面串号
      setSnapshot(null);
      setBlindBoxStats(null);
      blindBoxRawRef.current = null;
      setSynthesisStats(null);
      setOtherStats(null);
      setOfflineCacheAt(0);
      // 本地优先：先展示目标账号的浏览器缓存（WEB 端），再后台静默同步
      const target = accounts.find((a) => a.sid === sid) || null;
      if (target?.mid) {
        currentMidRef.current = target.mid;
        setCurrentAccount(target);
        currentAccountRef.current = target;
        await loadMidCache(target.mid);
      }
      setSyncing(true);
      try {
        await loadCachedQuick();
        await fetchData(true);
      } finally {
        setSyncing(false);
      }
    } catch (error) {
      console.error("Failed to switch account:", error);
      showToast("切换账号失败，请稍后重试");
    }
  }

  async function logout() {
    try {
      await dataFetch("/api/auth/logout", { method: "POST" });
    } catch (error) {
      console.error("Failed to logout:", error);
    }
    // 清除本地会话并回到登录页
    localStorage.removeItem("bili_live_sid");
    setCurrentAccount(null);
    currentAccountRef.current = null;
    setApiLoggedIn(false);
    setSnapshot(null);
    setBlindBoxStats(null);
    blindBoxRawRef.current = null;
    setSynthesisStats(null);
    // Tauri 静态导出的登录页是 /login.html，必须走 pageUrl 才能正确跳转
    window.location.href = pageUrl("/login");
  }

  /** 登录凭证失效时：清除会话并跳转登录页重新登录 */
  async function handleAuthExpired() {
    try {
      await dataFetch("/api/auth/logout", { method: "POST" });
    } catch { /* ignore */ }
    localStorage.removeItem("bili_live_sid");
    setCurrentAccount(null);
    currentAccountRef.current = null;
    setApiLoggedIn(false);
    setSnapshot(null);
    setBlindBoxStats(null);
    blindBoxRawRef.current = null;
    setSynthesisStats(null);
    setAuthError("B站登录已失效，请重新登录");
    window.location.href = pageUrl("/login");
  }

  const isLoggedIn = Boolean(currentAccount) || apiLoggedIn;

  /** 抽奖入口是否置灰：未登录或服务器账号（无登录凭证） */
  const lotteryDisabled = !isLoggedIn || serverAccount;
  const lotteryDisabledText = serverAccount
    ? "服务器账号无登录凭证，无法参与抽奖"
    : "请先登录账号后再参与抽奖";
  /** 打开抽奖页：帮助页与「主播」页入口共用同一页面与状态（服务器统一配置），只是两个入口。
   *  source 区分入口来源：仅主播状态下，帮助页入口的未抽奖用户显示提醒，主播页入口可正常抽奖。 */
  const openLottery = (source: "help" | "anchor" = "help") => {
    if (lotteryDisabled) {
      showOfflineToast(serverAccount ? "该功能需要登录凭证，服务器账号无法使用" : "请先登录账号");
      return;
    }
    setLotteryEntrySource(source);
    setLotteryOpen(true);
  };

  /** 「主播」页「其他」tab（活动素材下载下方）：复活曲截图 + 多人接力PK医药费 + 抽奖入口 */
  const anchorOtherTools = (
    <>
      {ANCHOR_TOOLS.map((tool) => (
        <ToolCard
          key={tool.title}
          icon={tool.icon}
          title={tool.title}
          desc={tool.desc}
          disabled={isToolDisabled(tool)}
          onClick={() => runTool(tool)}
        />
      ))}
      {/* 抽奖入口：与帮助页打开同一抽奖页面、同一状态；放在「多人接力PK医药费」下方 */}
      <LotteryEntryCard
        oddsDenom={lotteryOddsDenom}
        disabled={lotteryDisabled}
        disabledText={lotteryDisabledText}
        onClick={() => openLottery("anchor")}
      />
    </>
  );

  const isRealSnapshot = snapshot?.source === "real";

  // 礼物天选特殊处理：主播给自己发天选，昵称为空、ruid=0，归到当前登录账号
  // 实际花费需扣除未领取退还的电池（refund_price）
  const isTianxuanRecord = (r: any) => r.ruid === 0 && !r.r_uname;
  const tianxuanCoins = (r: any) => r.totalCoins - (Number(r.refund_price) || 0);
  const tianxuanUid = currentAccount?.mid ?? 0;
  // 每条记录的实际消费电池数 = totalCoins - refund_price（退款的电池不算实际花费）
  const recordActualCoins = (r: any) => r.totalCoins - (Number(r.refund_price) || 0);

  // ===== 派生数据聚合：useMemo 缓存 =====
  // 这是"iOS 卡顿/点击没反应"的系统性根因修复。
  // 此前这些聚合(按主播过滤、按月/日、按礼物 name 去重、排序等)在组件【每次渲染】都会
  // 重新对全部 records(可上万条)执行 filter/sort/reduce。而 page.tsx 是单一巨型组件，
  // 任何状态变化(点击托盘切换、粉丝/粉丝牌按钮、返回首页等无关操作)都会触发整页重渲染，
  // 全部重算一遍。安卓 WebView 用 V8(JIT 快)几乎无感，iOS 用 JavaScriptCore 明显慢，
  // 于是每次点击都卡顿数百毫秒，表现为"点了没反应"。
  // 修复：用 useMemo 缓存，仅当真正影响结果的输入变化时才重算，其余渲染直接复用缓存。
  const {
    filteredOverviewRecords, monthlyData, recentRecords, giftImgMap,
    overviewAnchors, periodAnchors, monthRecords, dayRecords, dailyData,
    maxDayCoins, calendarData, monthGiftSummary, giftTypeCount,
    consumptionCoins, consumptionCount, earnedGiftRecords, earnedGiftCount, earnedGiftTypes,
    monthGiftSummaryNew, actualDateRange, giftListSpendingTotal, giftSearchCandidates,
  } = useMemo(() => {
  const filteredOverviewRecords = snapshot ? (overviewAnchor
    ? snapshot.records.filter((r) => {
        if (r.status_msg === "已退回") return false;
        const uid = isTianxuanRecord(r) ? tianxuanUid : r.ruid;
        return uid === Number(overviewAnchor);
      })
    : snapshot.records.filter(r => r.status_msg !== "已退回")) : [];

  // 账户维度记录（不按主播筛选）：用于顶部统计、月度柱状图、日历图、主播饼图。
  // 这些"总数"只随日期变化，不随主播选择变化。
  const accountOverviewRecords = snapshot ? snapshot.records.filter(r => r.status_msg !== "已退回") : [];
  // 账户维度真实消费记录：排除包裹道具（合成产出、天选、红包都不是实际消费）
  const accountConsumptionRecords = accountOverviewRecords.filter(r => r.bag_desc !== "包裹道具");

  // 按月份聚合数据（跟随主播筛选；排除包裹道具，扣减退款）
  const monthlyData: MonthlyData[] = snapshot ? (() => {
    const map = new Map<string, { coins: number; count: number }>();
    for (const r of filteredOverviewRecords) {
      if (r.bag_desc === "包裹道具") continue;
      const d = new Date(r.timestamp * 1000);
      const key = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
      const existing = map.get(key) || { coins: 0, count: 0 };
      existing.coins += recordActualCoins(r);
      existing.count += 1;
      map.set(key, existing);
    }
    return Array.from(map.entries())
      .map(([month, v]) => ({ month, coins: v.coins, count: v.count }))
      .sort((a, b) => a.month.localeCompare(b.month));
  })() : [];

  // 最近10条记录（默认只展示最新1条，可折叠/展开）
  const recentRecords = snapshot ? [...snapshot.records]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 10) : [];

  // 礼物图标映射表（从records直接构建，覆盖所有gift_id）
  const giftImgMap = new Map<string, string>();
  if (snapshot) {
    for (const r of snapshot.records) {
      const key = `${r.gift_id}_${r.gift_name}`;
      if (r.gift_img && !giftImgMap.has(key)) {
        giftImgMap.set(key, fixImageUrl(r.gift_img));
      }
    }
  }

  // 主播列表（按电池数降序）
  const overviewAnchors: Array<{ ruid: number; rname: string; coins: number }> = snapshot ? (() => {
    // 礼物天选：昵称为空、ruid=0，归到当前登录账号，显示登录用户名，花费扣除退还。
    // 以 Map<ruid> 做 UID 整合：天选与本账号其他"给自己消费"（ruid===当前uid）自动合并到同一项，
    // 不会把天选单独当作该账号的全部消费。
    const map = new Map<number, { rname: string; coins: number }>();
    for (const r of accountConsumptionRecords) {
      const isTianxuan = isTianxuanRecord(r);
      const ruid = isTianxuan ? tianxuanUid : r.ruid;
      const existing = map.get(ruid) ?? { rname: isTianxuan ? (currentAccount?.uname || "自己") : r.r_uname, coins: 0 };
      existing.coins += recordActualCoins(r);
      map.set(ruid, existing);
    }
    return Array.from(map.entries())
      .map(([ruid, v]) => ({ ruid, rname: v.rname, coins: v.coins }))
      .sort((a, b) => b.coins - a.coins);
  })() : [];

  // 按选定日期范围计算的主播分布（不受 anchor 筛选影响，用于右侧饼图+下拉）
  const periodAnchors: Array<{ ruid: number; rname: string; coins: number }> = snapshot ? (() => {
    let records = accountConsumptionRecords;
    if (selectedMonth) {
      records = records.filter((r) => {
        const d = new Date(r.timestamp * 1000);
        const m = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
        return m === selectedMonth;
      });
    }
    if (selectedDay !== null) {
      records = records.filter((r) => {
        const d = new Date(r.timestamp * 1000);
        return d.getDate() === selectedDay;
      });
    }
    // 礼物天选：归到当前登录账号，显示登录用户名，花费扣除退还
    const map = new Map<number, { rname: string; coins: number }>();
    for (const r of records) {
      const isTianxuan = isTianxuanRecord(r);
      const ruid = isTianxuan ? tianxuanUid : r.ruid;
      const existing = map.get(ruid) ?? { rname: isTianxuan ? (currentAccount?.uname || "自己") : r.r_uname, coins: 0 };
      existing.coins += recordActualCoins(r);
      map.set(ruid, existing);
    }
    return Array.from(map.entries())
      .map(([ruid, v]) => ({ ruid, rname: v.rname, coins: v.coins }))
      .sort((a, b) => b.coins - a.coins);
  })() : [];

  // 当月记录（按 selectedMonth 筛选）
  const monthRecords = selectedMonth && snapshot
    ? filteredOverviewRecords.filter((r) => {
        const d = new Date(r.timestamp * 1000);
        const m = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
        return m === selectedMonth;
      })
    : [];

  // 当日记录（按 selectedDay 筛选，按主播筛选，用于礼物清单）
  const dayRecords = selectedDay !== null
    ? monthRecords.filter((r) => {
        const d = new Date(r.timestamp * 1000);
        return d.getDate() === selectedDay;
      })
    : [];

  // 每日聚合数据（用于日历；跟随主播筛选，排除包裹道具，扣减退款）
  const dailyData: Map<number, number> = (() => {
    const map = new Map<number, number>();
    for (const r of monthRecords) {
      if (r.bag_desc === "包裹道具") continue;
      const d = new Date(r.timestamp * 1000);
      const day = d.getDate();
      map.set(day, (map.get(day) ?? 0) + recordActualCoins(r));
    }
    return map;
  })();

  // 当月最大日消费（用于颜色强度）
  const maxDayCoins = dailyData.size > 0 ? Math.max(...dailyData.values()) : 1;

  // 日历数据
  const calendarData = selectedMonth ? (() => {
    const year = parseInt(selectedMonth.slice(0, 4));
    const month = parseInt(selectedMonth.slice(4, 6)) - 1;
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startDayOfWeek = firstDay.getDay(); // 0=Sun
    const daysInMonth = lastDay.getDate();
    // 调整为周一为起始
    const startOffset = startDayOfWeek === 0 ? 6 : startDayOfWeek - 1;
    const weeks: Array<Array<{ day: number | null; coins: number }>> = [];
    let currentWeek: Array<{ day: number | null; coins: number }> = [];
    for (let i = 0; i < startOffset; i++) {
      currentWeek.push({ day: null, coins: 0 });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      currentWeek.push({ day: d, coins: dailyData.get(d) ?? 0 });
      if (currentWeek.length === 7) {
        weeks.push(currentWeek);
        currentWeek = [];
      }
    }
    if (currentWeek.length > 0) {
      while (currentWeek.length < 7) {
        currentWeek.push({ day: null, coins: 0 });
      }
      weeks.push(currentWeek);
    }
    return { year, month: month + 1, weeks };
  })() : null;

  // 礼物清单汇总（按gift_name聚合，解决同名不同gift_id的重复问题）
  const monthGiftSummary = (() => {
    // 没有选中月份时显示全部记录，选中月份但没选日期时显示当月，选中日期时显示当天
    const rawRecords = selectedDay !== null ? dayRecords : (selectedMonth ? monthRecords : filteredOverviewRecords);
    // 过滤合成材料（gift_id=1不是最终送出礼物）
    const summaryRecords = rawRecords.filter(r => r.gift_id !== 1);
    const map = new Map<string, { gift_id: number; gift_name: string; gift_img: string; count: number; coins: number }>();
    for (const r of summaryRecords) {
      const key = r.gift_name;
      const existing = map.get(key) ?? {
        gift_id: r.gift_id,
        gift_name: r.gift_name,
        gift_img: giftImgMap.get(`${r.gift_id}_${r.gift_name}`) ?? fixImageUrl(r.gift_img) ?? "",
        count: 0,
        coins: 0,
      };
      existing.count += r.gift_num;
      existing.coins += r.totalCoins;
      // 优先使用有图标的gift_id
      if (!existing.gift_img && r.gift_img) {
        existing.gift_img = fixImageUrl(r.gift_img);
        existing.gift_id = r.gift_id;
      }
      map.set(key, existing);
    }
    return Array.from(map.values()).sort((a, b) => b.coins - a.coins);
  })();

  // Compute unique gift types (by gift_id + gift_name to handle same gift_id with different names)
  const giftTypeCount = snapshot ? new Set(snapshot.records.map(r => `${r.gift_id}_${r.gift_name}`)).size : 0;

  // 消费电池数（账户汇总，不随主播筛选变化）：所有消费记录 - 包裹道具，每条记录扣减退款
  const consumptionCoins = accountConsumptionRecords.reduce((sum, r) => sum + recordActualCoins(r), 0);
  // 消费次数（账户汇总）：真实消费记录条数（排除包裹道具）
  const consumptionCount = accountConsumptionRecords.length;

  // 赚取礼物统计（包裹道具，排除合成消费gift_id=1）
  const earnedGiftRecords = filteredOverviewRecords.filter(r => r.bag_desc === "包裹道具" && r.gift_id !== 1);
  const earnedGiftCount = earnedGiftRecords.reduce((sum, r) => sum + r.gift_num, 0);
  const earnedGiftTypes = new Set(earnedGiftRecords.map(r => r.gift_name)).size;

  // 礼物清单汇总
  // 显示逻辑：列出所有实际送出的礼物（含包裹道具），排除合成材料
  // 合成材料判断：gift_id=1 且不在天选礼物/红包礼物列表，且 gift_name 不是"礼物天选"
  // displayCoins：用于清单展示的礼物价值（包裹道具=礼物本身价值，其他=实际花费）
  // coins：用于标题栏动态花费汇总的实际消费（包裹道具=0，其他=实际花费）
  // 验证：全部时间全部主播时，coins 汇总 = 顶部"消费电池"总数
  const rawRecords = giftSearchName
    ? (snapshot ? snapshot.records.filter(r => r.status_msg !== "已退回" && r.gift_name === giftSearchName) : [])
    : selectedDay !== null ? dayRecords : (selectedMonth ? monthRecords : filteredOverviewRecords);
  // 礼物搜索候选：全部时间全部主播的消费记录礼物名（排除已退回与合成材料），按数量降序
  const giftSearchCandidates = (() => {
    if (!snapshot) return [] as Array<{ name: string; img: string; count: number }>;
    const tianxuanGiftIds = new Set((synthesisStats?.tianxuanGifts ?? []).map(g => g.id));
    const redPocketGiftIds = new Set((synthesisStats?.redPocketGifts ?? []).map(g => g.id));
    const map = new Map<string, { name: string; img: string; count: number }>();
    for (const r of snapshot.records) {
      if (r.status_msg === "已退回") continue;
      if (r.gift_id === 1 && r.gift_name !== "礼物天选" && !tianxuanGiftIds.has(r.gift_id) && !redPocketGiftIds.has(r.gift_id)) continue;
      const existing = map.get(r.gift_name);
      if (existing) {
        existing.count += r.gift_num;
        if (!existing.img && r.gift_img) existing.img = fixImageUrl(r.gift_img);
      } else {
        map.set(r.gift_name, { name: r.gift_name, img: fixImageUrl(r.gift_img) ?? "", count: r.gift_num });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  })();
  // 标题栏动态花费汇总（全部实际消费，不含包裹道具，不受清单显示过滤影响）
  const giftListSpendingTotal = rawRecords
    .filter(r => r.bag_desc !== "包裹道具")
    .reduce((sum, r) => sum + recordActualCoins(r), 0);
  const monthGiftSummaryNew = (() => {
    // 合成材料排除：gift_id=1 且不在天选/红包列表，且不是"礼物天选"
    const tianxuanGiftIds = new Set((synthesisStats?.tianxuanGifts ?? []).map(g => g.id));
    const redPocketGiftIds = new Set((synthesisStats?.redPocketGifts ?? []).map(g => g.id));
    const map = new Map<string, { uid: string; gift_id: number; gift_name: string; gift_img: string; count: number; coins: number; displayCoins: number }>();
    for (const r of rawRecords) {
      // 排除合成材料：gift_id=1 且不在天选/红包列表，且不是"礼物天选"
      if (r.gift_id === 1 && r.gift_name !== "礼物天选" && !tianxuanGiftIds.has(r.gift_id) && !redPocketGiftIds.has(r.gift_id)) continue;
      const isTx = isTianxuanRecord(r);
      // 天选礼物按图片链接分组（同一链接=同一类），正常礼物按名称分组
      const key = isTx ? `tx_${r.gift_img}` : r.gift_name;
      const existing = map.get(key) ?? {
        uid: key,
        gift_id: r.gift_id,
        gift_name: r.gift_name,
        gift_img: isTx ? (fixImageUrl(r.gift_img) ?? "") : (giftImgMap.get(`${r.gift_id}_${r.gift_name}`) ?? fixImageUrl(r.gift_img) ?? ""),
        count: 0,
        coins: 0,
        displayCoins: 0,
      };
      existing.count += r.gift_num;
      // coins：实际花费（包裹道具=0，因为不是消费；自发天选是真实消费，正常计费）
      existing.coins += (r.bag_desc === "包裹道具") ? 0 : recordActualCoins(r);
      // displayCoins：清单展示用（包裹道具=礼物本身价值，其他=实际花费）
      existing.displayCoins += (r.bag_desc === "包裹道具") ? r.totalCoins : recordActualCoins(r);
      if (!existing.gift_img && r.gift_img) {
        existing.gift_img = fixImageUrl(r.gift_img);
        existing.gift_id = r.gift_id;
      }
      map.set(key, existing);
    }
    return Array.from(map.values()).sort((a, b) => b.displayCoins - a.displayCoins);
  })();

  // 实际日期范围（从第一条到最后一条礼物记录）
  const actualDateRange = filteredOverviewRecords.length > 0 ? (() => {
    const sorted = [...filteredOverviewRecords].sort((a, b) => a.timestamp - b.timestamp);
    return { start: formatDateShort(formatTimestamp(sorted[0].timestamp)), end: formatDateShort(formatTimestamp(sorted[sorted.length - 1].timestamp)) };
  })() : null;

    return {
      filteredOverviewRecords, monthlyData, recentRecords, giftImgMap,
      overviewAnchors, periodAnchors, monthRecords, dayRecords, dailyData,
      maxDayCoins, calendarData, monthGiftSummary, giftTypeCount,
      consumptionCoins, consumptionCount, earnedGiftRecords, earnedGiftCount, earnedGiftTypes,
      monthGiftSummaryNew, actualDateRange, giftListSpendingTotal, giftSearchCandidates,
    };
  }, [snapshot, overviewAnchor, selectedMonth, selectedDay, currentAccount, synthesisStats, giftSearchName]);

  // 底部托盘导航：切换页面
  function handleDockChange(tab: DockTabKey) {
    if (tab === "fans") { pushView("revenue", "home"); }
    else if (tab === "anchor") {
      pushView("anchor", "home");
    }
    else if (tab === "help") { pushView("screenshot", "home"); }
    else { pushView("pending", "home"); }
  }
  // 当前托盘高亮项
  const dockTab: DockTabKey = activeModule === "revenue" ? "fans"
    : activeModule === "anchor" ? "anchor"
    : activeModule === "screenshot" ? "help"
    : "pending";

  // 冷启动不再阻塞首页：更新检查/下载/热更新激活均在后台静默完成
  // （见冷启动 effect），完成后通过顶部提示条引导用户点击刷新生效。

  // ===== 更新卡片状态派生 =====
  // 冷启动自动检查+自动下载，无需手动点检查按钮。卡片颜色随状态变化：
  // 绿=已是最新、黄=热更新、红=原生更新、灰=检查失败可重试。
  const updateCurrent =
    versionDisplay?.native && versionDisplay.native !== "0.0.0"
      ? versionDisplay.native
      : "…";
  // 当前版本完整显示（含日期小版本标记）："V1.2.0-20260816"
  // WEB 端没有原生包，但版本显示与客户端统一为 V{版本}-{日期}（版本取自 tauri.conf.json），
  // CI 构建序号只用于内部比较新旧，不进显示文本。
  const updateCurrentFull = isWeb
    ? pwa.currentLabel
    : versionDisplay?.full || (updateCurrent !== "…" ? `V${updateCurrent}` : "…");
  // 最新版本完整显示（与当前版本格式一致：版本号+紧凑日期；热更新带 ota 序号）
  const nativeLatestDate = compactBuildDate(updateResult?.native.date || "");
  const updateLatestFull = isWeb
    ? pwa.latestSeq && pwa.latestSeq > pwa.currentSeq
      ? pwa.latestLabel || pwa.currentLabel
      : ""
    : updateResult?.native.available
    ? `V${updateResult.native.serverVersion || ""}${nativeLatestDate ? `-${nativeLatestDate}` : ""}`
    : updateResult?.hot.available && !updateResult?.hot.shellTooOld
    ? formatHotUpdateVersion(updateResult.hot.version || "")
    : "";
  const updateHasUpdate = isWeb
    ? !!(pwa.latestSeq && pwa.latestSeq > pwa.currentSeq)
    : !!(
        updateResult?.native.available ||
        (updateResult?.hot.available && !updateResult?.hot.shellTooOld)
      );
  const nativeDownloading =
    !!updateResult?.native.available && nativeSilentDownloaded.kind === "downloading";
  /** 下载进度百分比：total 未知（如响应无 Content-Length）时返回 null，圆形按钮退化为不确定态圆环 */
  const pctOf = (p: { downloaded: number; total: number } | null): number | null =>
    p && p.total > 0 ? Math.max(0, Math.min(100, Math.round((p.downloaded / p.total) * 100))) : null;
  const nativeDownloadPct =
    nativeSilentDownloaded.kind === "downloading"
      ? pctOf({ downloaded: nativeSilentDownloaded.progress, total: nativeSilentDownloaded.total })
      : null;
  const applyDownloadPct = pctOf(updateProgress);

  let updateCard: {
    bg: string;
    border: string;
    title: string;
    sub: string;
    button: string;
    label: string;
    action: (() => void) | null;
    disabled: boolean;
    note?: string;
    /** 正在下载：圆形按钮边缘显示旋转圆环，按钮内显示百分比 */
    busy?: boolean;
    /** 旋转圆环颜色（Tailwind border 类） */
    ring?: string;
  };
  if (isWeb) {
    // PWA：新版本由 Service Worker 在后台下载（install 阶段无进度事件），
    // 下载完成后必须由用户点击"点击刷新"切换，避免自动刷新打断操作（与客户端热更新一致）
    const pwaReady = pwa.status === "ready";
    const pwaDownloading = pwa.status === "downloading";
    if (pwaReady || pwaDownloading) {
      updateCard = {
        bg: "bg-yellow-50/70",
        border: "border-yellow-200",
        title: "text-yellow-900",
        sub: "text-yellow-800/75",
        button: "bg-[#eab308] hover:bg-[#ca8a04]",
        label: pwaReady ? "点击刷新" : "下载中",
        action: pwaReady ? pwa.apply : null,
        disabled: !pwaReady,
        note: pwaReady ? "新内容已下载完成，点击立即刷新生效" : "正在后台下载新版本，请稍候…",
      };
    } else if (pwa.status === "checking") {
      updateCard = {
        bg: "bg-gray-50/70",
        border: "border-gray-200",
        title: "text-gray-900",
        sub: "text-gray-700/75",
        button: "bg-[#9ca3af] hover:bg-[#6b7280]",
        label: "正在检查",
        action: null,
        disabled: true,
        note: "正在检查是否有新版本…",
      };
    } else if (pwa.status === "error") {
      updateCard = {
        bg: "bg-gray-50/70",
        border: "border-gray-200",
        title: "text-gray-900",
        sub: "text-gray-700/75",
        button: "bg-[#9ca3af] hover:bg-[#6b7280]",
        label: "点击重试",
        action: () => { void pwa.check(); },
        disabled: false,
        note: pwa.error || "检查失败，请稍后重试",
      };
    } else if (pwa.status === "latest") {
      updateCard = {
        bg: "bg-green-50/70",
        border: "border-green-200",
        title: "text-green-900",
        sub: "text-green-800/75",
        button: "bg-[#22c55e] hover:bg-[#16a34a]",
        label: "已是最新",
        action: null,
        disabled: false,
        note: undefined,
      };
    } else {
      updateCard = {
        bg: "bg-green-50/70",
        border: "border-green-200",
        title: "text-green-900",
        sub: "text-green-800/75",
        button: "bg-[#22c55e] hover:bg-[#16a34a]",
        label: "检查更新",
        action: () => { void pwa.check(); },
        disabled: false,
        note: pwa.supported ? "网页版会自动检查并在后台下载新版本" : undefined,
      };
    }
  } else if (updateResult?.native.available) {
    // 下载中（后台静默下载 / 一步下载）：圆形按钮内显示百分比，卡片下方不再单独弹进度条
    const downloading = nativeDownloading || (updateApplying && applyDownloadPct !== null);
    const pct = nativeDownloading ? nativeDownloadPct : applyDownloadPct;
    updateCard = {
      bg: "bg-red-50/70",
      border: "border-red-200",
      title: "text-red-900",
      sub: "text-red-800/75",
      button: "bg-[#ef4444] hover:bg-[#dc2626]",
      label: downloading ? (pct !== null ? `${pct}%` : "下载中") : "点击重装",
      action: handleApplyUpdate,
      disabled: updateApplying || nativeDownloading,
      busy: downloading,
      ring: "border-red-500/25 border-t-red-500",
      note: downloading
        ? "正在后台下载安装包…"
        : nativeSilentDownloaded.kind === "ready" &&
            (nativeSilentDownloaded.platform === "android" || nativeSilentDownloaded.platform === "ios")
          ? "安装包已下载完成，点击重装进入安装流程"
          : "点击后自动下载安装包并安装，完成后自动重启",
    };
  } else if (updateResult?.hot.available && !updateResult.hot.shellTooOld) {
    // 热更新下载中（冷启动后台下载或点击刷新触发）：同样只在圆形按钮显示百分比
    const downloading = updateProgress !== null;
    updateCard = {
      bg: "bg-yellow-50/70",
      border: "border-yellow-200",
      title: "text-yellow-900",
      sub: "text-yellow-800/75",
      button: "bg-[#eab308] hover:bg-[#ca8a04]",
      label: downloading ? (applyDownloadPct !== null ? `${applyDownloadPct}%` : "下载中") : "点击刷新",
      action: downloading ? null : handleActivateHotUpdate,
      disabled: updateApplying || downloading,
      busy: downloading,
      ring: "border-yellow-500/25 border-t-yellow-500",
      note: hotUpdateReady
        ? "新内容已下载完成，点击立即刷新生效"
        : downloading
          ? "正在后台下载新版本…"
          : "前端资源更新，点击后自动刷新生效，无需重装",
    };
  } else if (updateResult === null) {
    updateCard = {
      bg: "bg-gray-50/70",
      border: "border-gray-200",
      title: "text-gray-900",
      sub: "text-gray-700/75",
      button: "bg-[#9ca3af] hover:bg-[#6b7280]",
      label: updateChecking ? "正在检查" : "点击重试",
      action: handleCheckUpdates,
      disabled: updateChecking,
      note: "自动检查未完成，可点击重试",
    };
  } else if (updateResult.native.checkFailed) {
    updateCard = {
      bg: "bg-gray-50/70",
      border: "border-gray-200",
      title: "text-gray-900",
      sub: "text-gray-700/75",
      button: "bg-[#9ca3af] hover:bg-[#6b7280]",
      label: updateChecking ? "正在检查" : "点击重试",
      action: handleCheckUpdates,
      disabled: updateChecking,
      note: `原生更新检查失败（${updateResult.native.error || "网络异常"}），请重试`,
    };
  } else {
    // 无更新：按钮显示"检查更新"可点；手动检查无更新后短暂（5s）显示"已是最新"再自动恢复。
    // （shellTooOld：有前端更新但需更高版本 APP，不闪烁"已是最新"，保持可点重试）
    const flashing = updateLatestFlash;
    updateCard = {
      bg: "bg-green-50/70",
      border: "border-green-200",
      title: "text-green-900",
      sub: "text-green-800/75",
      button: "bg-[#22c55e] hover:bg-[#16a34a]",
      label: flashing ? "已是最新" : "检查更新",
      action: flashing ? null : handleCheckUpdates,
      disabled: false,
      note: updateResult?.hot.shellTooOld
        ? "检测到前端更新，但需要更高版本 APP 才能应用，请稍后再试"
        : undefined,
    };
  }

  return (
    <main className="page-main flex flex-col min-h-0 bg-[#f5f5f5] text-[#1f1c17]">
      {/* 首页启动兜底：没有任何本地登录凭证（bili_live_sid）时立即跳登录页。
          内联脚本解析到即同步执行，不依赖 React 水合或 JS chunk 是否成功加载——
          个别安卓 WebView 解析现代语法失败/存储受限时，页面会永远停在静态 HTML 的
          「加载中...」占位，这里保证仍能进入登录页完成扫码。
          只放在应用首页（而非 root layout）：官网 bili-bili.icu 的 / 内部改写到 /landing，
          复用 root layout；放在 layout 里会把官网首页也重定向到登录页。
          Tauri 静态导出的登录页是 /login.html，Web/dev 是 /login（与 pageUrl 一致）。 */}
      <script
        dangerouslySetInnerHTML={{
          __html:
            "(function(){try{var p=location.pathname;" +
            "if(p!=='/'&&p!=='/index.html')return;" +
            "if(localStorage.getItem('bili_live_sid'))return;" +
            "location.replace('" +
            (process.env.NEXT_PUBLIC_IS_TAURI_PROD === "1" ? "/login.html" : "/login") +
            "');}catch(e){}})();",
        }}
      />
      {/* PC 端自定义窗口标题栏（仅 Tauri 桌面环境显示）：含刷新 / 置顶 / 最小化 / 关闭 */}
      <WindowTitleBar />
      {/* 热更新已就绪提示条：冷启动后台已下载+激活新内容（页面仍是旧资源），点击立即刷新生效。
          不自动刷新，避免打断用户当前操作 */}
      {(hotUpdateReady || (isWeb === true && pwa.status === "ready")) && (
        <div className="px-3 pt-2">
          <button
            onClick={() => (isWeb === true && pwa.status === "ready" ? pwa.apply() : window.location.reload())}
            className="w-full flex items-center gap-2.5 rounded-xl bg-yellow-50 border border-yellow-200 px-3.5 py-2.5 text-center shadow-[0_8px_30px_rgba(202,138,4,0.15)]"
          >
            <span className="flex-1 text-sm font-medium text-yellow-900">新内容已准备就绪，点击立即生效 ↻</span>
          </button>
        </div>
      )}
      {/* Content Area - scrollable, 底部留白由 .page-scroll-area 计算（含托盘栏与系统安全区） */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden relative page-scroll-area" style={{ overscrollBehavior: "none" }}>

      {/* Offline banner */}
      {!isOnline && (
        <div className="content-wrapper px-2 py-2">
          <div className="flex items-center gap-2 rounded-lg bg-gray-100 border border-black/10 px-3 py-2">
            <span className="text-base">📴</span>
            <div className="flex-1">
              <p className="text-sm font-medium text-black/70">离线模式</p>
              <p className="text-xs text-black/45">当前无网络连接，正在使用本地缓存数据（收入、盲盒、合成、礼物等）。需要联网的功能（粉丝清理、粉丝牌清理、扫码登录等）暂不可用。</p>
            </div>
          </div>
        </div>
      )}

      {/* 浏览器缓存提示（WEB 端）：当前展示的是上次缓存的浏览器数据，尚未与服务器同步 */}
      {isOnline && offlineCacheAt > 0 && (
        <div className="content-wrapper px-2 pt-2">
          <div className="flex items-center gap-2 rounded-lg bg-sky-50 border border-sky-200 px-3 py-2">
            <span className="text-base">💾</span>
            <div className="flex-1">
              <p className="text-sm font-medium text-sky-900">浏览器缓存数据</p>
              <p className="text-xs text-sky-900/60">数据更新于 {fmtAgo(offlineCacheAt)}，正在后台获取最新数据…</p>
            </div>
          </div>
        </div>
      )}

      {/* Auth error banner */}
      {authError && (
        <div className="content-wrapper px-2 py-2 bg-amber-50 rounded-lg flex items-center gap-2">
          <p className="flex-1 text-sm text-amber-800">{authError}</p>
          {bootTimedOut && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="shrink-0 rounded-md bg-amber-500 px-2.5 py-1 text-xs font-medium text-white"
            >
              重新加载
            </button>
          )}
        </div>
      )}

      {/* 首次初始化 / 重建数据：全屏遮罩，标题栏展示当前阶段与进度，下方为功能轮播 */}
      {isFirstTime && syncing && createPortal(
        <DataInitOverlay
          progress={fetchProgress}
          onAbortAnchor={() => {
            anchorAbortRef.current?.();
            // 中止后不再等待流水任务收尾：消费记录此时已加载完毕，直接关闭全屏遮罩，
            // 否则遮罩会退回"消费记录"阶段并停在无进度文案的状态，像是卡住了。
            setIsFirstTime(false);
          }}
        />,
        document.body
      )}

      {/* Revenue module - 保持挂载，切换模块时仅切换 display，避免重新绘制图表/卡顿 */}
      <div className="min-h-full flex flex-col" style={{ display: activeModule === "revenue" ? "flex" : "none" }}>
        <RevenueModuleContent
          snapshot={snapshot}
          activeTab={activeTab}
          syncing={syncing}
          loading={loading}
          isLocalAccount={isLocalAccount}
          lastRefreshTime={lastRefreshTime}
          consumptionCoins={consumptionCoins}
          consumptionCount={consumptionCount}
          giftTypeCount={giftTypeCount}
          overviewAnchors={overviewAnchors}
          recentRecords={recentRecords}
          isRealSnapshot={isRealSnapshot}
          monthlyData={monthlyData}
          selectedMonth={selectedMonth}
          selectedDay={selectedDay}
          calendarData={calendarData}
          maxDayCoins={maxDayCoins}
          periodAnchors={periodAnchors}
          overviewAnchor={overviewAnchor}
          pieActive={pieActive}
          pieIsMobile={pieIsMobile}
          pieTipPos={pieTipPos}
          monthGiftSummaryNew={monthGiftSummaryNew}
          giftListSpendingTotal={giftListSpendingTotal}
          giftSearchCandidates={giftSearchCandidates}
          giftSearchName={giftSearchName}
          setGiftSearchName={setGiftSearchName}
          actualDateRange={actualDateRange}
          showGiftSaveModal={showGiftSaveModal}
          blindBoxStats={blindBoxStats}
          blindBoxFilters={blindBoxFilters}
          selectedCastleGift={selectedCastleGift}
          showCastleModal={showCastleModal}
          synthesisStats={synthesisStats}
          showHistoricalDebug={showHistoricalDebug}
          otherStats={otherStats}
          showStatsRules={showStatsRules}
          showGiftListRules={showGiftListRules}
          currentAccount={currentAccount}
          statsRulesRef={statsRulesRef}
          giftListRulesRef={giftListRulesRef}
          setActiveTab={setActiveTab}
          refreshData={handleRefresh}
          isServerAccount={currentAccount?.source === "server"}
          setSelectedMonth={setSelectedMonth}
          setSelectedDay={setSelectedDay}
          setOverviewAnchor={setOverviewAnchor}
          setPieActive={setPieActive}
          setPieTipPos={setPieTipPos}
          setShowStatsRules={setShowStatsRules}
          setShowGiftListRules={setShowGiftListRules}
          setShowGiftSaveModal={setShowGiftSaveModal}
          setCastleAnchorStats={setCastleAnchorStats}
          setSelectedCastleGift={setSelectedCastleGift}
          setShowCastleModal={setShowCastleModal}
          setShowHistoricalDebug={setShowHistoricalDebug}
          handleDateFilter={handleDateFilter}
          handleAnchorFilter={handleAnchorFilter}
          openAnchorBubbleChart={openAnchorBubbleChartStable}
          showToast={showToast}
          formatTimestamp={formatTimestamp}
          formatDateShort={formatDateShort}
          monthLabel={monthLabel}
          formatCoinsShort={formatCoinsShort}
          fixImageUrl={fixImageUrl}
          formatProfit={formatProfit}
          otherToolsExtra={fansOtherTools}
          synthesisToolsExtra={fansSynthesisTools}
        />
      </div>

      {/* 主播数据 - 保持挂载避免切换闪烁 */}
      {/* WEB 端 或 客户端检测到无直播间：显示客户端下载引导提示，主播数据模块保持挂载仅隐藏 */}
      <div style={{ display: activeModule === "anchor" ? "block" : "none" }}>
        {showAnchorPromo && (
          <div className="content-wrapper px-2 min-w-0 py-3">
            <div className="mx-auto max-w-2xl overflow-hidden rounded-2xl border border-black/10 bg-white/85 pb-6 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
              {/* 头部：图标 + 标题 + 引导语 */}
              <div className="bg-gradient-to-b from-[#f5f5f5] to-white px-6 pb-6 pt-8 text-center sm:px-8">
                <div className="flex items-center justify-center gap-3">
                  <img
                    src="/orig_icon.png"
                    alt="B瓜"
                    width={64}
                    height={64}
                    className="h-16 w-16 rounded-[18px]"
                  />
                  <h2 className="text-2xl font-semibold text-[#1f1c17]">主播功能</h2>
                </div>
                {/* WEB 端：仅保留第一条提示，且不用无序列表格式（纯文本段落） */}
                {isWeb ? (
                  <p className="mx-auto mt-3 max-w-md text-left text-sm leading-relaxed text-black/60">
                    这些功能需要客户端，下载后即可解锁，单文件免安装。
                  </p>
                ) : (
                  <ul className="mx-auto mt-3 max-w-md space-y-2 text-left text-sm leading-relaxed text-black/60">
                    <li className="flex gap-2.5">
                      <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-black/30" />
                      <span>
                        主播功能只有主播账号可以使用，可以推荐爱播安装。
                      </span>
                    </li>
                    <li className="flex gap-2.5">
                      <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-black/30" />
                      <span>
                        如果当前账号是主播，说明没有被正确识别，点击[帮助]中的[重建数据]，或者进群反馈。
                      </span>
                    </li>
                  </ul>
                )}
              </div>
              {/* 功能亮点：卡片网格 */}
              <div className="grid grid-cols-1 gap-3 px-4 pb-2 pt-1 sm:grid-cols-2 sm:px-6">
                {ANCHOR_PROMO_FEATURES.map((f) => (
                  <div key={f.title} className="rounded-xl border border-[#ececec] bg-white p-4 shadow-sm">
                    <h4 className="text-sm font-semibold text-[#1f1c17]">{f.title}</h4>
                    <p className="mt-1.5 text-xs leading-5 text-[#6b6b6b]">{f.desc}</p>
                  </div>
                ))}
              </div>
              {/* 行动按钮：下载客户端 + 网站首页（仅 WEB 端显示；客户端内非主播账号不显示）
                  必须用主域名绝对地址 + 新窗口：本应用跑在 app.bili-bili.icu 子域名下，
                  相对路径 /landing 会在应用内（子域名/客户端本地页）打开，而不是真正的官网。
                  绝对地址在 Tauri 里由 ExternalLinkHandler 交给系统浏览器打开。 */}
              {isWeb && (
                <div className="flex flex-col items-center gap-3 px-6 pb-8 pt-6">
                  <a
                    href="https://bili-bili.icu/#download"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex w-full max-w-xs items-center justify-center rounded-full bg-[#1f1c17] px-6 py-3 text-sm font-semibold text-white transition hover:opacity-90"
                  >
                    下载客户端（免费）
                  </a>
                  <a
                    href="https://bili-bili.icu/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-black/45 underline-offset-2 transition hover:text-black/75 hover:underline"
                  >
                    访问网站首页
                  </a>
                </div>
              )}
            </div>
          </div>
        )}
        {/* WEB 端完全不挂载收益模块：不注册刷新引用、不发 fast 缓存读取、不探测收益——
            "主播"页只显示上方下载引导提示；也因此不会写入/覆盖任何 noRevenue 标记，
            该账号在客户端上的收益探测与标记完全不受影响。
            客户端（isWeb === false）：保持挂载（display:none 隐藏）避免切换闪烁。 */}
        {isWeb === false && (
        <div style={{ display: showAnchorPromo ? "none" : "block" }}>
        <AnchorDataModule
          key={currentAccount?.sid ?? "no-account"}
          anchorName={currentAccount?.uname ?? ""}
          anchorFace={fixImageUrl(currentAccount?.face ?? "")}
          mid={currentAccount?.mid ?? 0}
          uname={currentAccount?.uname ?? ""}
          isServerAccount={currentAccount?.source === "server"}
          syncing={syncing}
          activityMaterials={anchorMaterials}
          lastRefreshTime={lastRefreshTime}
          isLocalAccount={isLocalAccount}
          onFetchRequest={anchorRefreshRef}
          abortRef={anchorAbortRef}
          onRefresh={handleRefresh}
          showToast={showToast}
          onFetchProgress={(p) =>
            // 退避/等待类事件可能不带宽高比：沿用上一次的百分比，避免圆球水位突然归零
            setFetchProgress((prev) => (p ? { ...p, ratio: p.ratio ?? prev?.ratio } : null))
          }
          onNoRevenue={() => {
            // 登录探测判定该账号无收益：置位标记，"主播"页面改为显示客户端下载引导提示。
            // 不再额外轻提示：切换到下载引导页本身已经足够明显，再弹提示纯属打扰。
            setCurrentAccount((prev) => {
              const next = prev ? { ...prev, noRevenue: true } : prev;
              currentAccountRef.current = next;
              return next;
            });
            setHasLiveRoom(false);
            setLiveRoomChecked(true);
          }}
          otherToolsExtra={anchorOtherTools}
        />
        </div>
        )}
      </div>

      {/* B站小工具 - 保持挂载，仅切换 display */}
      <div style={{ display: activeModule === "screenshot" ? "block" : "none" }}>
        <div className="content-wrapper px-2 min-w-0 py-3">
          {toolsPage === "home" && (
              <>
              <div className="grid grid-cols-1 gap-3">
                {/* 公告卡片：管理员在 admin 页编辑，置顶显示 */}
                {helpAnnouncement.trim() && (
                  <div className="rounded-xl border border-[#f39c12]/25 bg-[#fdf6ec] px-3 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.06)]">
                    <div className="flex items-center justify-center gap-2 mb-2 text-base font-bold text-[#d68910]">
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" /></svg>
                      公告
                    </div>
                    <p className="text-xs leading-relaxed text-black/70 whitespace-pre-wrap">{helpAnnouncement}</p>
                  </div>
                )}
                {/* 投票卡片：管理员在 admin 页勾选「显示」才渲染；「开启」关闭时按钮区只显示「不可参加」。
                    仅登录用户可参与，每个账号只能投一次、可点另一选项改票。 */}
                {voteCfg?.visible && (
                  <div className="rounded-xl border border-[#00a1d6]/25 bg-[#f2fbff] px-3 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.06)]">
                    {/* 标记居最左、标题整行水平居中：左右等分轨道（1fr auto 1fr）保证标题居中。
                        不能给标题加百分比 max-width——中轨是 auto（由标题撑开），百分比相对轨道自身
                        计算会把标题压到自己宽度的 70%，短标题也显示不下。
                        防重叠由网格天然保证：左轨下限（1fr 的 auto 最小值）= 标记固有宽度，
                        标题过长时中轨吃满剩余空间、右轨缩到 0，truncate 截断且不压标记 */}
                    <div className="mb-1.5 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                      <span className="flex items-center gap-1.5 justify-self-start whitespace-nowrap text-base font-bold text-[#00a1d6]">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                        匿名投票
                      </span>
                      {voteCfg.title.trim() && (
                        <span className="min-w-0 truncate text-sm font-semibold text-black/80">{voteCfg.title}</span>
                      )}
                    </div>
                    {voteCfg.description.trim() && (
                      <p className="mt-1 text-center text-xs leading-relaxed text-black/60 whitespace-pre-wrap">{voteCfg.description}</p>
                    )}
                    {voteCfg.enabled ? (
                      <>
                        <div className="mx-auto mt-2.5 flex max-w-[16rem] gap-6">
                          <button
                            type="button"
                            disabled={voteSubmitting}
                            onClick={() => submitVote("yes")}
                            className={`flex-1 rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:opacity-60 ${
                              voteMyChoice === "yes"
                                ? "border-emerald-500 bg-emerald-500 text-white"
                                : "border-emerald-500/40 bg-white text-emerald-600 hover:bg-emerald-50"
                            }`}
                          >
                            <span>{voteCfg.yesText}<span className="ml-1.5 font-normal opacity-80">{voteCounts.yes} 票</span></span>
                          </button>
                          <button
                            type="button"
                            disabled={voteSubmitting}
                            onClick={() => submitVote("no")}
                            className={`flex-1 rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:opacity-60 ${
                              voteMyChoice === "no"
                                ? "border-red-500 bg-red-500 text-white"
                                : "border-red-500/40 bg-white text-red-500 hover:bg-red-50"
                            }`}
                          >
                            <span>{voteCfg.noText}<span className="ml-1.5 font-normal opacity-80">{voteCounts.no} 票</span></span>
                          </button>
                        </div>
                        <p className="mt-1.5 text-center text-[10px] text-black/40">
                          {voteMyChoice
                            ? "你已投票，点另一个选项可更改"
                            : voteLoggedIn
                              ? "每个账号只能投一次，投票后可更改"
                              : "登录后才能参与投票"}
                        </p>
                      </>
                    ) : (
                      <>
                        {/* 投票关闭：选项与票数仍展示，但按钮禁用，仅提示「不可参加」 */}
                        <div className="mx-auto mt-2.5 flex max-w-[16rem] gap-6">
                          <button
                            type="button"
                            disabled
                            className={`flex-1 cursor-not-allowed rounded-lg border px-3 py-1.5 text-xs font-medium ${
                              voteMyChoice === "yes"
                                ? "border-emerald-500/30 bg-emerald-50 text-emerald-700/50"
                                : "border-black/15 bg-black/5 text-black/40"
                            }`}
                          >
                            <span>{voteCfg.yesText}<span className="ml-1.5 font-normal opacity-80">{voteCounts.yes} 票</span></span>
                          </button>
                          <button
                            type="button"
                            disabled
                            className={`flex-1 cursor-not-allowed rounded-lg border px-3 py-1.5 text-xs font-medium ${
                              voteMyChoice === "no"
                                ? "border-red-500/30 bg-red-50 text-red-500/50"
                                : "border-black/15 bg-black/5 text-black/40"
                            }`}
                          >
                            <span>{voteCfg.noText}<span className="ml-1.5 font-normal opacity-80">{voteCounts.no} 票</span></span>
                          </button>
                        </div>
                        <p className="mt-1.5 text-center text-[10px] text-black/40">不可参加</p>
                      </>
                    )}
                  </div>
                )}
                {/* 更新状态卡片：冷启动自动检查+自动下载，无需手动点击检查。
                    按钮与卡片颜色随状态变化：绿=已是最新、黄=更新就绪、红=原生更新、灰=检查失败。
                    连续点击卡片 10 次触发显示"管理后台"入口（原版本号卡片连击功能迁移至此）。
                    WEB 端（PWA）与客户端共用同一张卡片：版本号取 CI 构建序号，
                    新版本由 Service Worker 后台下载，完成后点击"点击刷新"生效。 */}
                <div
                  onClick={() => {
                    const next = versionClickCount + 1;
                    setVersionClickCount(next);
                    if (next >= 10) {
                      setVersionClickCount(0);
                      // 十连击仅显示"管理后台"卡片，不再直接进入 admin。
                      // 点击"管理后台"卡片才触发登录流程（首次弹密码框/非首次后台静默登录）。
                      localStorage.setItem("bili_live_admin_used", "1");
                      setAdminUsed(true);
                    }
                  }}
                  className={`select-none rounded-xl border px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.06)] backdrop-blur ${updateCard.bg} ${updateCard.border}`}
                >
                  <div className="flex items-center justify-between gap-3">
                    {/* 状态/操作按钮：圆形按钮，4 字文案分 2 行显示（绿=无更新时可点"检查更新"；刚检查完短暂显示"已是最新"不可点） */}
                    <button
                      onClick={updateCard.action || undefined}
                      disabled={updateCard.disabled}
                      className={`relative shrink-0 h-12 w-12 rounded-full flex flex-col items-center justify-center text-xs font-semibold leading-tight text-white tabular-nums transition ${updateCard.button} ${updateCard.action ? "active:scale-95" : "cursor-default"}`}
                    >
                      {/* 下载中：圆形按钮边缘常见旋转圆环（无论百分比是否可得都表示正在下载） */}
                      {updateCard.busy && (
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute -inset-[3px] rounded-full border-2 animate-spin ${updateCard.ring || "border-black/15 border-t-black/50"}`}
                        />
                      )}
                      {/* 4 个汉字（如“点击刷新”）分 2 行显示；含百分比等其余文案单行展示，避免 100% 被拆行 */}
                      {/^[\u4e00-\u9fa5]{4}$/.test(updateCard.label) ? (
                        <>
                          <span>{updateCard.label.slice(0, 2)}</span>
                          <span>{updateCard.label.slice(2)}</span>
                        </>
                      ) : (
                        updateCard.label
                      )}
                    </button>
                    {/* 右侧信息区：版本信息 + 状态说明，在自身区域内居中 */}
                    <div className="min-w-0 flex-1 text-center">
                      {updateHasUpdate ? (
                        <>
                          <p className={`text-sm font-semibold ${updateCard.title}`}>当前版本： {updateCurrentFull}</p>
                          <p className={`mt-0.5 text-sm font-semibold ${updateCard.title}`}>最新版本： {updateLatestFull}</p>
                        </>
                      ) : (
                        <p className={`text-sm font-semibold ${updateCard.title}`}>当前版本： {updateCurrentFull}</p>
                      )}
                      {/* 状态说明（与版本信息同区域，保持原字体） */}
                      {updateCard.note && (
                        <p className={`mt-1 text-xs leading-relaxed ${updateCard.sub}`}>{updateCard.note}</p>
                      )}
                    </div>
                  </div>
                  {/* PWA 新版本后台下载：Service Worker install 无进度事件，用不确定态进度条 */}
                  {isWeb && pwa.status === "downloading" && (
                    <div className="mt-3">
                      <div className="h-1.5 rounded-full bg-yellow-100 overflow-hidden">
                        <div className="h-full w-1/3 rounded-full bg-[#eab308] progress-indeterminate" />
                      </div>
                      <p className="mt-1 text-[11px] text-yellow-800/75 text-center">正在后台下载新版本…</p>
                    </div>
                  )}
                  {/* 客户端原生/热更新下载进度已统一由上方圆形按钮（百分比 + 旋转圆环）表示，
                      不再在卡片下方弹出进度条 */}
                  {/* 更新应用中 */}
                  {updateApplying && !updateProgress && (
                    <div className="mt-3 flex items-center justify-center gap-2 text-xs text-black/50">
                      <span className="animate-spin">↻</span>
                      正在应用更新...
                    </div>
                  )}
                  {/* 成功提示 */}
                  {updateToast && !updateError && (
                    <div className="mt-3 rounded-lg bg-green-50 border border-green-200 p-2.5 text-xs text-green-800 text-center">
                      <p>{updateToast}</p>
                      {canRestart && (
                        <button
                          onClick={handleRestartApp}
                          className="mt-2 rounded-lg bg-[#6366f1] px-3 py-1.5 text-xs text-white font-semibold hover:bg-[#4f46e5] active:scale-95 transition"
                        >
                          立即重启
                        </button>
                      )}
                    </div>
                  )}
                  {/* 错误提示 */}
                  {updateError && (
                    <div className="mt-3 rounded-lg bg-red-50 border border-red-200 p-2.5 text-xs text-red-700 text-center">
                      {updateError}
                    </div>
                  )}
                </div>

                {/* 重建数据库卡片：只在有登录账号时显示；服务器账号无登录凭证不可用 */}
                {isLoggedIn && (
                  <div className={`rounded-xl border px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.06)] backdrop-blur ${serverAccount ? "border-black/5 bg-gray-100/60 opacity-60" : "border-indigo-200 bg-indigo-50/70"}`}>
                    <div className="flex items-center gap-4">
                    <button
                      onClick={() => {
                        if (serverAccount) {
                          showOfflineToast("该功能需要登录凭证，服务器账号无法使用");
                          return;
                        }
                        setShowRebuildDbConfirm(true);
                      }}
                      className={`shrink-0 w-12 h-12 rounded-full flex flex-col items-center justify-center text-xs font-semibold leading-tight text-white shadow-md transition disabled:opacity-50 disabled:cursor-not-allowed ${serverAccount ? "bg-gray-400 cursor-not-allowed" : "bg-[#6366f1] hover:bg-[#4f46e5] active:scale-95"}`}
                      disabled={rebuildDbLoading}
                    >
                      {rebuildDbLoading ? <span className="animate-spin text-xl">↻</span> : (
                        <>
                          <span>重建</span>
                          <span>数据</span>
                        </>
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <h3 className={`text-sm font-bold ${serverAccount ? "text-black/40" : "text-indigo-900"}`}>重建当前账号数据库</h3>
                      <p className={`mt-0.5 text-xs leading-relaxed ${serverAccount ? "text-black/40" : "text-indigo-800/75"}`}>
                        {serverAccount
                          ? "服务器账号无登录凭证，无法重新获取 B站 数据"
                          : "重新获取全部数据，只在数据严重不全时使用。如果只是正常更新近期数据，使用绿色环形按钮"}
                      </p>
                    </div>
                    {serverAccount && (
                      <svg className="w-4 h-4 text-black/30 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18 10a6 6 0 00-12 0" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 10v6a2 2 0 002 2h8a2 2 0 002-2v-6" /></svg>
                    )}
                    </div>
                    {/* 重建速度：控制从 B站 拉取数据的请求速率（所有更新路径统一生效），分立胶囊按钮 */}
                    {!serverAccount && (
                      <div className="mt-3 border-t border-indigo-200/70 pt-3">
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <span className="shrink-0 text-xs font-semibold text-indigo-900">重建速度</span>
                          <div className="flex flex-wrap items-center justify-center gap-1.5">
                            {FETCH_RATE_PRESETS.map((p) => {
                              const active = !rateCustom && fetchRate === p.rate;
                              return (
                                <button
                                  key={p.rate}
                                  title={p.hint}
                                  onClick={() => {
                                    setRateCustom(false);
                                    setCustomRateText("");
                                    applyFetchRate(p.rate);
                                  }}
                                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${active ? "border-[#6366f1] bg-[#6366f1] text-white shadow-sm" : "border-indigo-200 bg-white/80 text-indigo-900/70 hover:bg-indigo-100"}`}
                                >
                                  {p.label}
                                </button>
                              );
                            })}
                            <button
                              title={`自定义 ${MIN_FETCH_RATE}~${MAX_FETCH_RATE}（支持小数）`}
                              onClick={() => {
                                setRateCustom(true);
                                setCustomRateText(String(fetchRate));
                              }}
                              className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${rateCustom ? "border-[#6366f1] bg-[#6366f1] text-white shadow-sm" : "border-indigo-200 bg-white/80 text-indigo-900/70 hover:bg-indigo-100"}`}
                            >
                              自定义
                            </button>
                            {rateCustom && (
                              <>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={customRateText}
                                  onChange={(e) => {
                                    // 允许数字和一个小数点
                                    const raw = e.target.value.replace(/[^0-9.]/g, "");
                                    const dot = raw.indexOf(".");
                                    const t = dot >= 0
                                      ? raw.slice(0, dot + 1) + raw.slice(dot + 1).replace(/\./g, "")
                                      : raw;
                                    setCustomRateText(t);
                                    const v = Number(t);
                                    if (t !== "" && Number.isFinite(v) && v >= MIN_FETCH_RATE && v <= MAX_FETCH_RATE) {
                                      applyFetchRate(v);
                                    }
                                  }}
                                  onBlur={() => {
                                    const v = Number(customRateText);
                                    const clamped = customRateText !== "" && Number.isFinite(v)
                                      ? Math.min(MAX_FETCH_RATE, Math.max(MIN_FETCH_RATE, Math.round(v * 100) / 100))
                                      : fetchRate;
                                    setCustomRateText(String(clamped));
                                    applyFetchRate(clamped);
                                  }}
                                  className="w-14 rounded-full border border-indigo-200 bg-white px-2 py-1 text-center text-xs text-indigo-900 outline-none focus:border-[#6366f1]"
                                />
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {/* 数据补全 / 数据备份 / 数据导入：左侧补全 3 年消费记录，右侧本地备份与导入 */}
                {isLoggedIn && (
                  <div
                    className={`relative rounded-xl border px-3 py-3 shadow-[0_20px_80px_rgba(31,28,23,0.06)] backdrop-blur ${
                      DATA_BACKUP_IMPORT_DISABLED
                        ? "border-black/10 bg-gray-50/60"
                        : "border-emerald-200 bg-emerald-50/70"
                    }`}
                  >
                    <div className={`flex items-center gap-2.5 sm:gap-3 ${DATA_BACKUP_IMPORT_DISABLED ? "opacity-80" : ""}`}>
                      <button
                        type="button"
                        onClick={() => setShowPayHistoryGuide(true)}
                        disabled={DATA_BACKUP_IMPORT_DISABLED || backupBusy !== ""}
                        title={DATA_BACKUP_IMPORT_DISABLED ? "计划开发中，暂时未开放" : "补全消费"}
                        className="shrink-0 w-12 h-12 rounded-full flex flex-col items-center justify-center text-xs font-semibold leading-tight text-white shadow-md transition bg-[#f59e0b] hover:bg-[#d97706] active:scale-95 disabled:opacity-60"
                      >
                        <span>补全</span>
                        <span>消费</span>
                      </button>
                      <div className="min-w-0 flex-1 text-center">
                        <h3 className="text-[12px] font-bold leading-snug text-emerald-900 sm:text-[13px]">
                          数据补全丨数据备份丨数据导入
                        </h3>
                        <p className="mt-0.5 text-left text-[11px] leading-relaxed text-emerald-800/75">
                          B站只显示1年消费/3年流水，导入客服的Excel补齐消费记录，备份和导入所有数据
                        </p>
                        {backupBusy === "import" && backupImportText && (
                          <p className="mt-0.5 break-words text-[11px] leading-snug text-emerald-700">
                            {backupImportText}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-col items-stretch gap-1.5">
                        <button
                          type="button"
                          onClick={handleSaveBackup}
                          disabled={DATA_BACKUP_IMPORT_DISABLED || backupBusy !== ""}
                          className="whitespace-nowrap rounded-full bg-[#10b981] px-3 py-1.5 text-[11px] font-semibold leading-none text-white shadow-sm transition hover:bg-[#059669] active:scale-95 disabled:opacity-60"
                        >
                          {backupBusy === "export" ? "保存中..." : "备份数据"}
                        </button>
                        <button
                          type="button"
                          onClick={handleImportBackup}
                          disabled={DATA_BACKUP_IMPORT_DISABLED || backupBusy !== ""}
                          className="whitespace-nowrap rounded-full bg-[#60a5fa] px-3 py-1.5 text-[11px] font-semibold leading-none text-white shadow-sm transition hover:bg-[#3b82f6] active:scale-95 disabled:opacity-60"
                        >
                          {backupBusy === "import" ? "导入中..." : "导入数据"}
                        </button>
                      </div>
                      <input
                        ref={backupFileInputRef}
                        type="file"
                        accept=".json"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void handleImportBackupFile(file);
                        }}
                      />
                      <input
                        ref={excelFileInputRef}
                        type="file"
                        accept=".xlsx,.xlsm"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) {
                            setShowPayHistoryGuide(false);
                            void handleImportBackupFile(file);
                          }
                        }}
                      />
                    </div>
                    {DATA_BACKUP_IMPORT_DISABLED && (
                      <div
                        className="absolute inset-0 z-10 cursor-not-allowed rounded-xl"
                        title="计划开发中，暂时未开放"
                        aria-label="计划开发中，暂时未开放"
                        aria-disabled="true"
                      />
                    )}
                  </div>
                )}
                {/* 分享本软件：左侧圆形按钮点击复制网址，提示切换为「已经复制」 */}
                <div className="rounded-xl border border-black/10 bg-white/80 px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={async () => {
                        const url = "https://bili-bili.icu";
                        let copied = false;
                        try {
                          await navigator.clipboard.writeText(url);
                          copied = true;
                        } catch {
                          // 部分 WebView/权限受限环境下 Clipboard API 不可用，退回 execCommand
                          try {
                            const ta = document.createElement("textarea");
                            ta.value = url;
                            ta.style.position = "fixed";
                            ta.style.opacity = "0";
                            document.body.appendChild(ta);
                            ta.select();
                            copied = document.execCommand("copy");
                            document.body.removeChild(ta);
                          } catch {
                            copied = false;
                          }
                        }
                        if (!copied) {
                          showToast("复制失败，请手动复制");
                          return;
                        }
                        setShareCopied(true);
                        window.setTimeout(() => setShareCopied(false), 2500);
                      }}
                      aria-live="polite"
                      className={`shrink-0 w-12 h-12 rounded-full flex flex-col items-center justify-center text-xs font-semibold leading-tight text-white shadow-md transition select-none active:scale-95 bg-gradient-to-br from-[#ff6ec4] to-[#7873f5] ${shareCopied ? "share-copied-pop" : ""}`}
                    >
                      {shareCopied ? (
                        <>
                          <span>已经</span>
                          <span>复制</span>
                        </>
                      ) : (
                        <>
                          <span>分享</span>
                          <span>B瓜</span>
                        </>
                      )}
                    </button>
                    <div className="min-w-0 flex-1 flex justify-center">
                      <a
                        href="https://bili-bili.icu"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex max-w-full items-center justify-center truncate rounded-full border border-[#ece5f8] bg-[#f6f2fc] px-4 py-1 text-lg font-semibold text-[#5b3fa8] shadow-[inset_0_1px_rgba(255,255,255,0.9)] transition hover:bg-[#efe8fa] active:scale-95"
                      >
                        bili-bili.icu
                      </a>
                    </div>
                  </div>
                </div>
                {/* 赞助作者：位于「分享B瓜」卡片下方 */}
                <SponsorCard />
                {/* 天选红包：点击在 APP 内打开 /red 直播间列表 */}
                <RedLotteryEntryCard />
                {HELP_TOOLS.map((tool) => {
                  // 默认隐藏的工具（点赞/天选）：连击版本卡片 10 次解锁后（adminUsed）才显示
                  if (!adminUsed && HIDDEN_BY_DEFAULT_TOOLS.has(tool.title)) return null;
                  return (
                    <ToolCard
                      key={tool.title}
                      icon={tool.icon}
                      title={tool.title}
                      desc={tool.desc}
                      disabled={isToolDisabled(tool)}
                      onClick={() => runTool(tool)}
                      highlight={tool.title === LOTTERY_TOOL.title && autoLotteryRunning}
                      compact
                    />
                  );
                })}
                {/* 抽奖卡片：登录账号可抽奖（中奖率 1/n，奖品为一个月舰长，每人一次）；服务器账号/未登录置灰不可点击。
                    状态为「仅主播」时该入口不再隐藏：仍可打开，未抽奖用户看到"仅对主播开放"的提醒（见 LotteryPage） */}
                <LotteryEntryCard
                  oddsDenom={lotteryOddsDenom}
                  disabled={lotteryDisabled}
                  disabledText={lotteryDisabledText}
                  onClick={() => openLottery("help")}
                  compact
                />
                {/* 主播推荐卡片 */}
                <RecommendedAnchors />
                {/* 开机自启动卡片（仅 Windows 桌面展示） */}
                <AutostartCard />
                {/* 反馈卡片（微信群二维码，位于常见问题上方） */}
                <div className="rounded-xl border border-black/10 bg-white/80 px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur flex items-center justify-between gap-4">
                  <p className="text-base text-black/75 leading-relaxed">
                    有问题/反馈BUG/提需求，扫码入群。但请先看下面的常见问题，能解决大部分的疑问。
                  </p>
                  <button
                    type="button"
                    onClick={() => setWechatQrZoom(true)}
                    title="点击放大"
                    className="shrink-0 rounded-lg transition hover:opacity-80 active:scale-95"
                  >
                    <img
                      src={
                        wechatQrUrl
                          ? (wechatQrUrl.startsWith("/") ? serverApiUrl(wechatQrUrl) : wechatQrUrl)
                          : "/feedback.jpg"
                      }
                      alt="微信群二维码"
                      className="w-24 h-24 object-contain shrink-0"
                    />
                  </button>
                </div>
                {/* 常见问题卡片（管理员在 admin 页编辑；无内容则不显示）
                    选项卡式：问题行之间无间距，仅用横线分隔，节省空间 */}
                {helpFaq.length > 0 && (
                  <div className="rounded-xl border border-black/10 bg-white/80 px-3 py-3 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                    <h3 className="text-base font-bold mb-3">常见问题</h3>
                    <div className="divide-y divide-black/10 border-y border-black/10">
                      {helpFaq.map((item, i) => {
                        const open = openFaq === i;
                        return (
                          <div key={i}>
                            <button
                              onClick={() => setOpenFaq(open ? null : i)}
                              className="flex w-full items-center gap-2 px-3 py-2.5 text-left transition hover:bg-black/[0.03]"
                            >
                              <span className="min-w-0 flex-1 text-sm font-medium text-black/80">{item.q}</span>
                              <svg className={`w-4 h-4 shrink-0 text-black/30 transition-transform duration-200 ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                            </button>
                            <div className={`grid transition-all duration-200 ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                              <div className="overflow-hidden">
                                <p className="px-3 pb-3 text-xs leading-relaxed text-black/60 whitespace-pre-wrap">{item.a}</p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {/* 软件调试日志卡片：仅桌面客户端展示（读本机 data/logs/client-*.log）。
                    Web 端没有本机日志，且服务端日志属于全站内容，不在网页上展示。 */}
                {mounted && isTauri() && (
                <div className="rounded-xl border border-black/10 bg-white/80 px-3 py-3 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                  <div
                    className="flex items-center gap-1.5 cursor-pointer select-none"
                    onClick={() => {
                      setServerLogOpen((v) => {
                        const next = !v;
                        // 首次展开才去服务端读日志文件
                        if (next && !serverLogLoaded) void loadServerLog();
                        return next;
                      });
                    }}
                  >
                    <span
                      className={`inline-block text-[10px] text-black/50 transition-transform duration-200 ${
                        serverLogOpen ? "rotate-90" : ""
                      }`}
                    >
                      ▶
                    </span>
                    <h3 className="text-sm font-bold text-black/75">软件调试日志（用户不必关心）</h3>
                    <div className="ml-auto flex items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void copyServerLog();
                        }}
                        className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                          serverLogCopied
                            ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-700"
                            : "border-black/10 bg-white/70 text-black/55 hover:border-black/25 hover:text-black/80"
                        }`}
                      >
                        {serverLogCopied ? "已复制 ✓" : "复制"}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void loadServerLog();
                        }}
                        disabled={serverLogRefreshing}
                        className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium transition ${
                          serverLogRefreshing
                            ? "cursor-wait border-black/10 bg-white/70 text-black/40"
                            : "border-black/10 bg-white/70 text-black/55 hover:border-black/25 hover:text-black/80"
                        }`}
                      >
                        {serverLogRefreshing ? "刷新中…" : "刷新"}
                      </button>
                    </div>
                  </div>
                  {serverLogOpen && (
                    <div className="mt-2 max-h-72 overflow-y-auto rounded-xl bg-white/60 p-2 text-[11px] font-mono whitespace-pre-wrap break-all">
                      {serverLogText ? (
                        serverLogText
                      ) : (
                        <span className="text-black/40">暂无日志</span>
                      )}
                    </div>
                  )}
                </div>
                )}
                {/* 微信群二维码放大弹窗（点击遮罩关闭） */}
                {wechatQrZoom &&
                  createPortal(
                    <div
                      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
                      onClick={() => setWechatQrZoom(false)}
                    >
                      <div className="bg-white rounded-2xl p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={
                            wechatQrUrl
                              ? (wechatQrUrl.startsWith("/") ? serverApiUrl(wechatQrUrl) : wechatQrUrl)
                              : "/feedback.jpg"
                          }
                          alt="微信群二维码"
                          className="w-64 h-64 object-contain"
                        />
                        <div className="mt-3 text-center text-sm text-black/70 font-medium">扫码加入微信群</div>
                      </div>
                    </div>,
                    document.body,
                  )}
                {/* 已使用过 admin 后，显示管理后台入口卡片 */}
                {adminUsed && (
                  <button
                    onClick={attemptAdminLogin}
                    className="rounded-xl border border-black/10 bg-white/80 px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur text-left transition hover:border-black/20 hover:shadow-lg"
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-3xl">🛠️</span>
                      <div>
                        <h3 className="text-base font-bold">管理后台</h3>
                        <p className="mt-0.5 text-xs text-black/45">查看用户、配置盲盒与合成活动</p>
                      </div>
                      <svg className="w-4 h-4 text-black/30 ml-auto flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                    </div>
                  </button>
                )}
              </div>

              {/* 用户卡片：显示当前账号头像+昵称，可切换本机账号（置于页面下方） */}
              <div className="rounded-xl border border-black/10 bg-white/85 px-4 py-2 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur mt-3">
                {isLoggedIn ? (
                  <>
                    <div className="flex items-center gap-3 mb-3">
                      {currentAccount?.face ? (
                        <img src={fixImageUrl(currentAccount.face)} alt="" className="w-12 h-12 rounded-full object-cover" />
                      ) : (
                        <div className="w-12 h-12 rounded-full bg-black/5 flex items-center justify-center text-lg text-black/40">{currentAccount?.uname?.slice(0, 1) || "?"}</div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">{currentAccount?.uname || currentAccount?.mid || "未命名账号"}</div>
                        <div className="text-xs text-black/40">点击下方账号即可切换</div>
                      </div>
                      {currentAccount?.mid && (
                        <span className="ml-auto text-[10px] text-black/30">UID {currentAccount.mid}</span>
                      )}
                    </div>
                    {/* 账号列表：只显示本机登录的账号（当前账号已显示在最上方，不再重复列出） */}
                    <div className="space-y-1.5">
                      {accounts
                        .filter((acc) => acc.sid !== currentAccount?.sid)
                        .map((acc) => {
                        const isSelected = acc.sid === currentAccount?.sid;
                        return (
                          <div
                            key={acc.sid}
                            className={`w-full flex items-center gap-1 rounded-lg transition ${
                              isSelected ? "bg-[#1f1c17] text-white" : "hover:bg-black/5"
                            }`}
                          >
                            <button
                              onClick={() => switchAccount(acc.sid)}
                              className={`flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left text-sm ${isSelected ? "text-white" : "text-black"}`}
                            >
                              {acc.face ? (
                                <img src={fixImageUrl(acc.face)} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0" />
                              ) : (
                                <span className="w-7 h-7 rounded-full bg-black/5 flex items-center justify-center text-xs flex-shrink-0">{acc.uname.slice(0, 1)}</span>
                              )}
                              <span className="truncate flex-1">{acc.uname}</span>
                            </button>
                            <button
                              onClick={() => removeAccountFromList(acc.sid)}
                              title="从列表中删除（不会删除该账号数据，重新扫码登录即可恢复）"
                              className={`mr-1.5 flex-shrink-0 rounded p-1.5 transition hover:bg-black/5 hover:text-[#e74c3c] ${isSelected ? "text-white/50" : "text-black/30"}`}
                            >
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                              </svg>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex gap-2 mt-3">
                      <Link href="/login?qr=1" className="flex-1 rounded-lg border border-black/10 py-2 text-center text-sm text-black/70 hover:bg-black/5 transition">
                        添加新账号
                      </Link>
                      <button onClick={logout} className="flex-1 rounded-lg border border-red-200 py-2 text-center text-sm text-red-600 hover:bg-red-50 transition">
                        退出登录
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-full bg-black/5 flex items-center justify-center text-lg text-black/40">?</div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-semibold">未登录</div>
                      <div className="text-xs text-black/40">扫码登录后可查看你的数据</div>
                    </div>
                    <Link href="/login" className="flex-shrink-0 rounded-full bg-[#1f1c17] px-4 py-2 text-sm font-medium text-white transition hover:opacity-90">
                      扫码登录
                    </Link>
                  </div>
                )}
              </div>
              </>
            )}

            {/* Admin 密码弹窗 */}
            {showAdminPwd && createPortal(
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => { setShowAdminPwd(false); setAdminPwd(""); setAdminPwdError(""); }}>
                <div className="rounded-xl border border-black/10 bg-white p-6 shadow-xl w-72" onClick={(e) => e.stopPropagation()}>
                  <h3 className="text-sm font-semibold text-center mb-4">管理员验证</h3>
                  <input
                    type="password"
                    placeholder="请输入密码"
                    value={adminPwd}
                    onChange={(e) => { setAdminPwd(e.target.value); setAdminPwdError(""); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        handleAdminLogin();
                      }
                    }}
                    className={`w-full rounded-lg border px-3 py-2 text-sm focus:outline-none ${adminPwdError ? "border-[#e74c3c]" : "border-black/10 focus:border-black/30"}`}
                    autoFocus
                  />
                  {adminPwdError && <p className="text-xs text-[#e74c3c] mt-1">{adminPwdError}</p>}
                  <div className="flex gap-2 mt-3">
                    <button
                      onClick={handleAdminLogin}
                      className="flex-1 rounded-lg bg-[#1f1c17] py-2 text-sm text-white font-medium hover:opacity-90 transition"
                    >
                      确认
                    </button>
                    <button
                      onClick={() => { setShowAdminPwd(false); setAdminPwd(""); setAdminPwdError(""); }}
                      className="flex-1 rounded-lg border border-black/10 py-2 text-sm text-black/60 hover:bg-gray-50 transition"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

            {/* 重建数据库确认弹窗 */}
            {showRebuildDbConfirm && createPortal(
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => !rebuildDbLoading && setShowRebuildDbConfirm(false)}>
                <div className="rounded-xl border border-black/10 bg-white p-5 shadow-xl w-[300px] mx-4" onClick={(e) => e.stopPropagation()}>
                  <div className="mb-4">
                    <h3 className="text-base font-semibold text-indigo-900 text-center">⚠️ 确认重建数据库？</h3>
                    <p className="mt-3 text-sm text-black/70 leading-relaxed">
                      删除本地保存的在线数据（最近 1 年消费记录、主播流水等），重新从 B 站拉取全部数据，耗时较长。
                      已导入的 3 年历史消费记录会保留。
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={handleRebuildDatabase}
                      disabled={rebuildDbLoading}
                      className="flex-1 rounded-lg bg-[#6366f1] py-2.5 text-sm text-white font-semibold hover:bg-[#4f46e5] transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {rebuildDbLoading ? "删除中..." : "确认删除并重建"}
                    </button>
                    <button
                      onClick={() => setShowRebuildDbConfirm(false)}
                      disabled={rebuildDbLoading}
                      className="flex-1 rounded-lg border border-black/10 py-2.5 text-sm text-black/60 hover:bg-gray-50 transition disabled:opacity-50"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

            {/* 补全消费：客服导出 3 年消费记录 Excel 的 5 步提示面板 */}
            <PayHistoryGuideModal
              open={showPayHistoryGuide}
              importBusy={backupBusy === "import"}
              onClose={() => setShowPayHistoryGuide(false)}
              onImport={handleImportExcel}
            />

            {/* 备份频率确认弹窗：距上次保存不足 1 年时提示 */}
            {backupConfirmDate && createPortal(
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => !backupBusy && setBackupConfirmDate("")}>
                <div className="rounded-xl border border-black/10 bg-white p-5 shadow-xl w-[320px] mx-4" onClick={(e) => e.stopPropagation()}>
                  <div className="mb-4">
                    <h3 className="text-base font-semibold text-emerald-900 text-center">⚠️ 确认保存备份？</h3>
                    <p className="mt-3 text-sm text-black/70 leading-relaxed">
                      官方会保留最近1年的记录，所以本地保存1年做一次就够了，你上次保存是{backupConfirmDate}，没必要频繁保存。
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={handleConfirmSaveBackup}
                      disabled={backupBusy !== ""}
                      className="flex-1 rounded-lg bg-[#10b981] py-2.5 text-sm text-white font-semibold hover:bg-[#059669] transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {backupBusy === "export" ? "保存中..." : "仍然保存"}
                    </button>
                    <button
                      onClick={() => setBackupConfirmDate("")}
                      disabled={backupBusy !== ""}
                      className="flex-1 rounded-lg border border-black/10 py-2.5 text-sm text-black/60 hover:bg-gray-50 transition disabled:opacity-50"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

            {/* 原生更新防砖确认弹窗：点击安装前提示手动安装流程与失败回退方案 */}
            {showNativeConfirm && createPortal(
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => !updateApplying && setShowNativeConfirm(false)}>
                <div className="rounded-xl border border-black/10 bg-white p-5 shadow-xl w-[300px] mx-4" onClick={(e) => e.stopPropagation()}>
                  <div className="mb-4">
                    <h3 className="text-base font-semibold text-amber-900 text-center">⚠️ 确认安装新版本？</h3>
                    <p className="mt-3 text-sm text-black/70 leading-relaxed">
                      核心安装包需手动覆盖安装（Android 弹出系统安装界面，iOS 弹出"用其他应用打开"由自签工具完成）。
                      若安装失败，请前往官网下载最新安装包覆盖安装，<b>不要卸载当前软件</b>，以免数据丢失。
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={handleNativeConfirmInstall}
                      disabled={updateApplying}
                      className="flex-1 rounded-lg bg-[#d97706] py-2.5 text-sm text-white font-semibold hover:bg-[#b45309] transition disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {updateApplying ? "安装中..." : "确认安装"}
                    </button>
                    <button
                      onClick={() => setShowNativeConfirm(false)}
                      disabled={updateApplying}
                      className="flex-1 rounded-lg border border-black/10 py-2.5 text-sm text-black/60 hover:bg-gray-50 transition disabled:opacity-50"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

            {/* 粉丝牌「一键清理非舰粉丝牌」危险操作确认弹窗：删除大量粉丝牌不可逆，二次确认 */}
            {showMedalCleanConfirm && createPortal(
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setShowMedalCleanConfirm(false)}>
                <div className="rounded-xl border border-black/10 bg-white p-5 shadow-xl w-[320px] mx-4" onClick={(e) => e.stopPropagation()}>
                  <div className="mb-4">
                    <h3 className="text-base font-semibold text-[#e74c3c] text-center">⚠️ 确认清理非舰粉丝牌？</h3>
                    <p className="mt-3 text-sm text-black/70 leading-relaxed">
                      此操作会删除你所有舰长以外的粉丝牌，这是个危险操作，谨慎！如果你想删除大量但不是全部的粉丝牌，可以点击“选择”中的全选，然后再剔除想保留的粉丝牌即可
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => {
                        const deletable = medalsList.filter((i) => i.medal.can_delete).map((i) => i.medal.medal_id);
                        setMedalsSelected(new Set(deletable));
                        setShowMedalCleanConfirm(false);
                        removeSelectedMedals(deletable);
                      }}
                      className="flex-1 rounded-lg bg-[#e74c3c] py-2.5 text-sm text-white font-semibold hover:opacity-90 transition"
                    >
                      确认清理
                    </button>
                    <button
                      onClick={() => setShowMedalCleanConfirm(false)}
                      className="flex-1 rounded-lg border border-black/10 py-2.5 text-sm text-black/60 hover:bg-gray-50 transition"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </div>,
              document.body
            )}

            {/* 批量取关 */}
            {activeModule === "screenshot" && toolsPage === "unfollow" && (
              <div className="space-y-3">
                {/* 返回 + 操作栏 */}
                <div className="flex items-center gap-4">
                  <button onClick={() => { pushView(toolSourceModuleRef.current, "home"); resetFollowings(); }} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 -ml-1 text-sm text-black/60 hover:bg-black/5 hover:text-black/90 transition active:scale-95">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                    返回
                  </button>
                  <span className="text-sm font-semibold">批量取关</span>
                  <InfoHint text="如果只想保留最常看的几位主播，选择[最常访问]➡️选择➡️全选➡️剔除最常看的主播➡️取关" />
                  {followingsTotal > 0 && <span className="text-xs text-black/40">共 {followingsTotal} 个关注</span>}
                  <div className="ml-auto flex items-center gap-2">
                    <button onClick={refreshFollowings} disabled={followingsLoading || followingsRemoving || !!followingsBusyText} className="shrink-0 rounded-full border border-black/15 px-3 py-1 text-xs text-black/60 hover:bg-gray-50 transition disabled:opacity-50">
                      <svg className={`w-3.5 h-3.5 inline-block mr-0.5 ${followingsLoading ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                      {followingsLoading ? "刷新中..." : "刷新"}
                    </button>
                  </div>
                </div>

                {/* 视图切换：最近关注 / 最常访问 */}
                <div className="flex items-center gap-3">
                  <div className="inline-flex rounded-lg bg-black/5 p-0.5">
                    <button
                      onClick={() => switchFollowingsOrder("recent")}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${followingsOrder === "recent" ? "bg-white text-black/80 shadow-sm" : "text-black/45 hover:text-black/70"}`}
                    >
                      最近关注
                    </button>
                    <button
                      onClick={() => switchFollowingsOrder("attention")}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${followingsOrder === "attention" ? "bg-white text-black/80 shadow-sm" : "text-black/45 hover:text-black/70"}`}
                    >
                      最常访问
                    </button>
                  </div>
                  {followingsMsg ? (
                    <span className="min-w-0 flex-1 text-xs leading-relaxed text-[#e74c3c]">{followingsMsg}</span>
                  ) : followingsBusyText ? (
                    <span className="min-w-0 flex-1 text-xs text-black/45">{followingsBusyText}</span>
                  ) : null}
                </div>

                {/* 快捷操作 */}
                {followingsTotal > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => prepareUnfollow("today")}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                    >
                      取关今日
                    </button>
                    <button
                      onClick={() => prepareUnfollow("week")}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                    >
                      取关1周内
                    </button>
                    <div className="flex items-center gap-1.5 rounded-lg border border-black/15 bg-white px-2.5 py-1 text-xs text-black/70">
                      <button
                        onClick={() => prepareUnfollow("days")}
                        disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                        className="rounded border border-[#e74c3c]/30 bg-[#e74c3c]/5 px-2 py-0.5 text-xs text-[#e74c3c] font-medium hover:bg-[#e74c3c]/10 transition disabled:opacity-50"
                      >
                        取关
                      </button>
                      <input
                        type="number"
                        min={1}
                        inputMode="numeric"
                        value={unfollowDaysInput}
                        onChange={(e) => setUnfollowDaysInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") prepareUnfollow("days"); }}
                        disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                        placeholder="30"
                        className="w-9 rounded border border-black/10 px-1 py-0.5 text-center text-xs appearance-none [-moz-appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none focus:outline-none focus:border-black/30 disabled:opacity-50"
                      />
                      <span>天内</span>
                    </div>
                    <button
                      onClick={() => prepareUnfollow("all")}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                    >
                      全部取关
                    </button>
                    <button
                      onClick={() => prepareUnfollow("nonmutual")}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className="rounded-lg bg-[#e67e22] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                    >
                      取关非互粉
                    </button>
                    <button
                      onClick={() => { setFollowingsSelectMode(!followingsSelectMode); setFollowingsSelected(new Set()); }}
                      disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${followingsSelectMode ? "bg-black/10 text-black/60" : "bg-black/5 text-black/50 hover:bg-black/10"}`}
                    >
                      {followingsSelectMode ? "取消选择" : "选择"}
                    </button>
                    {followingsSelectMode && (
                      <>
                        <button
                          onClick={() => toggleSelectAllFollowings()}
                          disabled={followingsRemoving || followingsLoading || !!followingsBusyText}
                          className="rounded-lg bg-black/5 px-3 py-1.5 text-xs text-black/50 font-medium hover:bg-black/10 transition disabled:opacity-50"
                        >
                          {followingsAll && followingsAll.length > 0 && followingsSelected.size === followingsAll.length ? "取消全选" : "全选"}
                        </button>
                        <button
                          onClick={() => prepareUnfollow("selected")}
                          disabled={followingsRemoving || followingsSelected.size === 0}
                          className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                        >
                          {followingsRemoving ? "处理中..." : `取关 ${followingsSelected.size > 0 ? `(${followingsSelected.size})` : ""}`}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {/* 批量取关确认弹窗 */}
                {unfollowConfirm && createPortal(
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setUnfollowConfirm(null)}>
                    <div className="rounded-xl border border-black/10 bg-white p-5 shadow-xl w-[320px] mx-4" onClick={(e) => e.stopPropagation()}>
                      <div className="mb-4">
                        <h3 className="text-base font-semibold text-[#e74c3c] text-center">
                          {unfollowConfirm.kind === "all"
                            ? "⚠️ 确认取关全部关注？"
                            : unfollowConfirm.kind === "nonmutual"
                              ? "⚠️ 确认取关非互粉 UP？"
                              : unfollowConfirm.kind === "today"
                                ? "⚠️ 确认取关今日关注的 UP？"
                                : unfollowConfirm.kind === "week"
                                  ? "⚠️ 确认取关1周内关注的 UP？"
                                  : unfollowConfirm.kind === "days"
                                    ? `⚠️ 确认取关 ${unfollowConfirm.days} 天内关注的 UP？`
                                    : "⚠️ 确认取关选中的 UP？"}
                        </h3>
                        <p className="mt-3 text-sm text-black/70 leading-relaxed">
                          {unfollowConfirm.kind === "all"
                            ? `这个操作会取关你的全部 ${unfollowConfirm.targets.length} 个关注，危险操作，谨慎！`
                            : unfollowConfirm.kind === "nonmutual"
                              ? `这个操作会取关所有未互粉的 ${unfollowConfirm.targets.length} 位 UP 主，取关后不可撤销，谨慎操作`
                              : unfollowConfirm.kind === "today"
                                ? `这个操作会取关今日关注的 ${unfollowConfirm.targets.length} 位 UP 主，取关后不可撤销，谨慎操作`
                                : unfollowConfirm.kind === "week"
                                  ? `这个操作会取关1周内关注的 ${unfollowConfirm.targets.length} 位 UP 主，取关后不可撤销，谨慎操作`
                                  : unfollowConfirm.kind === "days"
                                    ? `这个操作会取关最近 ${unfollowConfirm.days} 天内关注的 ${unfollowConfirm.targets.length} 位 UP 主，取关后不可撤销，谨慎操作`
                                    : `这个操作会取关选中的 ${unfollowConfirm.targets.length} 位 UP 主，取关后不可撤销，谨慎操作`}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => {
                            const targets = unfollowConfirm.targets;
                            setUnfollowConfirm(null);
                            unfollowUsers(targets);
                          }}
                          className="flex-1 rounded-lg bg-[#e74c3c] py-2.5 text-sm text-white font-semibold hover:opacity-90 transition"
                        >
                          确认取关
                        </button>
                        <button
                          onClick={() => setUnfollowConfirm(null)}
                          className="flex-1 rounded-lg border border-black/10 py-2.5 text-sm text-black/60 hover:bg-gray-50 transition"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>,
                  document.body
                )}

                {/* 关注列表 */}
                {followingsLoading && followingsList.length === 0 ? (
                  <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">加载中...</div>
                ) : followingsList.length > 0 ? (
                  <div className="space-y-1.5">
                    {followingsList.map((f) => {
                      // attribute 6=互粉（bit 4 表示对方也关注了我）
                      const isMutual = (f.attribute & 0x04) !== 0;
                      const isSelected = followingsSelected.has(f.mid);
                      return (
                        <div
                          key={f.mid}
                          onClick={() => followingsSelectMode && toggleFollowingSelect(f.mid)}
                          className={`flex items-center gap-3 rounded-lg border p-2.5 transition ${followingsSelectMode ? "cursor-pointer" : ""} ${isSelected ? "border-[#e74c3c] bg-red-50" : "border-black/10 bg-white"}`}
                        >
                          {followingsSelectMode && (
                            <div className={`w-4 h-4 rounded border flex-shrink-0 flex items-center justify-center ${isSelected ? "bg-[#e74c3c] border-[#e74c3c]" : "border-black/20"}`}>
                              {isSelected && <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
                            </div>
                          )}
                          <img src={fixImageUrl(f.face)} alt="" className="w-9 h-9 rounded-full flex-shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-medium truncate">{f.uname}</span>
                              {isMutual && <span className="text-[10px] text-[#00a1d6] bg-[#00a1d6]/10 px-1 rounded">互粉</span>}
                            </div>
                            <div className="text-[10px] text-black/35">关注于 {new Date(f.mtime * 1000).toLocaleDateString("zh-CN")}</div>
                          </div>
                          <button
                            onClick={(e) => { e.stopPropagation(); unfollowUsers([f.mid]); }}
                            disabled={followingsRemoving}
                            className="ml-auto flex-shrink-0 rounded-md border border-[#e74c3c]/30 bg-[#e74c3c]/5 px-2 py-1 text-[10px] text-[#e74c3c] font-medium hover:bg-[#e74c3c]/10 transition disabled:opacity-50"
                          >
                            取关
                          </button>
                        </div>
                      );
                    })}
                    {followingsHasMore && (
                      <button
                        onClick={() => loadFollowings(followingsPn + 1, true, followingsOrder)}
                        disabled={followingsLoading || followingsRemoving}
                        className="w-full rounded-lg border border-black/10 bg-white py-2 text-xs text-black/50 hover:bg-black/5 transition disabled:opacity-50"
                      >
                        {followingsLoading ? "加载中..." : "加载更多"}
                      </button>
                    )}
                  </div>
                ) : (
                  !followingsMsg && <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">点击上方按钮加载关注列表</div>
                )}
              </div>
            )}

            {/* 粉丝清理 */}
            {activeModule === "screenshot" && toolsPage === "fans" && (
              <div className="space-y-3">
                {/* 返回 + 操作栏 */}
                <div className="flex items-center gap-4">
                  <button onClick={() => { pushView(toolSourceModuleRef.current, "home"); setFansList([]); setFansSelectMode(false); setFansSelected(new Set()); setFansMsg(""); }} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 -ml-1 text-sm text-black/60 hover:bg-black/5 hover:text-black/90 transition active:scale-95">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                    返回
                  </button>
                  <span className="text-sm font-semibold">粉丝清理</span>
                  {fansTotal > 0 && <span className="text-xs text-black/40">共 {fansTotal} 个粉丝</span>}
                  <div className="ml-auto flex items-center gap-2">
                    {fansMsg && <span className="text-xs text-[#e74c3c]">{fansMsg}</span>}
                    <button onClick={() => { loadFans(1); setFansSelectMode(false); setFansSelected(new Set()); setFansMsg(""); }} disabled={fansLoading} className="shrink-0 rounded-full border border-black/15 px-3 py-1 text-xs text-black/60 hover:bg-gray-50 transition disabled:opacity-50">
                      <svg className={`w-3.5 h-3.5 inline-block mr-0.5 ${fansLoading ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                      {fansLoading ? "刷新中..." : "刷新"}
                    </button>
                  </div>
                </div>

                {/* 操作按钮 */}
                {fansList.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => setFansCleanConfirm("all")}
                      disabled={fansRemoving}
                      className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                    >
                      一键清理全部
                    </button>
                    <button
                      onClick={() => setFansCleanConfirm("nonmutual")}
                      disabled={fansRemoving}
                      className="rounded-lg bg-[#e67e22] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                    >
                      一键清理非互关
                    </button>
                    <button
                      onClick={() => { setFansSelectMode(!fansSelectMode); setFansSelected(new Set()); }}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${fansSelectMode ? "bg-black/10 text-black/60" : "bg-black/5 text-black/50 hover:bg-black/10"}`}
                    >
                      {fansSelectMode ? "取消选择" : "选择"}
                    </button>
                    {fansSelectMode && (
                      <>
                        <button onClick={toggleSelectAll} className="rounded-lg bg-black/5 px-3 py-1.5 text-xs text-black/50 font-medium hover:bg-black/10 transition">
                          {fansSelected.size === fansList.length ? "取消全选" : "全选"}
                        </button>
                        <button
                          onClick={() => removeFans(Array.from(fansSelected))}
                          disabled={fansRemoving || fansSelected.size === 0}
                          className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                        >
                          移除 {fansSelected.size > 0 ? `(${fansSelected.size})` : ""}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {/* 粉丝清理危险操作确认弹窗：清空全部/非互关均不可逆，二次确认 */}
                {fansCleanConfirm !== "" && createPortal(
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setFansCleanConfirm("")}>
                    <div className="rounded-xl border border-black/10 bg-white p-5 shadow-xl w-[320px] mx-4" onClick={(e) => e.stopPropagation()}>
                      <div className="mb-4">
                        <h3 className="text-base font-semibold text-[#e74c3c] text-center">
                          {fansCleanConfirm === "all" ? "⚠️ 确认清理全部粉丝？" : "⚠️ 确认清理非互关粉丝？"}
                        </h3>
                        <p className="mt-3 text-sm text-black/70 leading-relaxed">
                          {fansCleanConfirm === "all"
                            ? "这个操作会删除你的所有粉丝，危险操作，尤其对于主播，谨慎！这个功能通常是消费大哥/大姐清空无关粉丝，或者退网时清空"
                            : "这个操作会删除你的所有非互关粉丝，危险操作，尤其对于主播，谨慎！这个功能通常是消费大哥/大姐清空无关粉丝"}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => {
                            // 确认后按弹窗类型取目标：全部粉丝 / 非互关粉丝（attribute bit1 未置位）
                            const targets = fansCleanConfirm === "all"
                              ? fansList.map((f) => f.mid)
                              : fansList.filter((f) => (f.attribute & 0x02) === 0).map((f) => f.mid);
                            setFansCleanConfirm("");
                            removeFans(targets);
                          }}
                          className="flex-1 rounded-lg bg-[#e74c3c] py-2.5 text-sm text-white font-semibold hover:opacity-90 transition"
                        >
                          确认清理
                        </button>
                        <button
                          onClick={() => setFansCleanConfirm("")}
                          className="flex-1 rounded-lg border border-black/10 py-2.5 text-sm text-black/60 hover:bg-gray-50 transition"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>,
                  document.body
                )}

                {/* 粉丝列表 */}
                {fansLoading && fansList.length === 0 ? (
                  <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">加载中...</div>
                ) : fansList.length > 0 ? (
                  <div className="space-y-1.5">
                    {fansList.map((fan) => {
                      const isMutual = (fan.attribute & 0x06) >= 2; // attribute 2=已关注 6=互粉
                      const isDeactivated = fan.uname === "账号已注销";
                      const isSelected = fansSelected.has(fan.mid);
                      return (
                        <div
                          key={fan.mid}
                          onClick={() => fansSelectMode && toggleFanSelect(fan.mid)}
                          className={`flex items-center gap-3 rounded-lg border p-2.5 transition ${fansSelectMode ? "cursor-pointer" : ""} ${isSelected ? "border-[#e74c3c] bg-red-50" : isDeactivated ? "border-black/10 bg-black/5" : "border-black/10 bg-white"}`}
                        >
                          {fansSelectMode && (
                            <div className={`w-4 h-4 rounded border flex-shrink-0 flex items-center justify-center ${isSelected ? "bg-[#e74c3c] border-[#e74c3c]" : "border-black/20"}`}>
                              {isSelected && <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
                            </div>
                          )}
                          <img src={fixImageUrl(fan.face)} alt="" className={`w-9 h-9 rounded-full flex-shrink-0 ${isDeactivated ? "opacity-40 grayscale" : ""}`} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className={`text-sm font-medium truncate ${isDeactivated ? "text-black/30" : ""}`}>{fan.uname}</span>
                              {isDeactivated && <span className="text-[10px] text-black/30 bg-black/10 px-1 rounded">已注销</span>}
                              {isMutual && !isDeactivated && <span className="text-[10px] text-[#00a1d6] bg-[#00a1d6]/10 px-1 rounded">互关</span>}
                            </div>
                            <div className="text-[10px] text-black/35">关注于 {new Date(fan.mtime * 1000).toLocaleDateString("zh-CN")}</div>
                          </div>
                          <button
                            onClick={(e) => { e.stopPropagation(); removeFans([fan.mid]); }}
                            disabled={fansRemoving}
                            className="ml-auto flex-shrink-0 rounded-md border border-[#e74c3c]/30 bg-[#e74c3c]/5 px-2 py-1 text-[10px] text-[#e74c3c] font-medium hover:bg-[#e74c3c]/10 transition disabled:opacity-50"
                          >
                            移除
                          </button>
                        </div>
                      );
                    })}
                    {fansHasMore && (
                      <button
                        onClick={() => loadFans(fansPn + 1, true)}
                        disabled={fansLoading}
                        className="w-full rounded-lg border border-black/10 bg-white py-2 text-xs text-black/50 hover:bg-black/5 transition disabled:opacity-50"
                      >
                        {fansLoading ? "加载中..." : "加载更多"}
                      </button>
                    )}
                  </div>
                ) : (
                  !fansMsg && <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">点击上方按钮加载粉丝列表</div>
                )}
              </div>
            )}

            {/* 粉丝牌清理 */}
            {activeModule === "screenshot" && toolsPage === "medal" && (
              <div className="space-y-3">
                {/* 返回 + 操作栏 */}
                <div className="flex items-center gap-4">
                  <button onClick={() => { pushView(toolSourceModuleRef.current, "home"); setMedalsList([]); setMedalsSelectMode(false); setMedalsSelected(new Set()); }} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 -ml-1 text-sm text-black/60 hover:bg-black/5 hover:text-black/90 transition active:scale-95">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                    返回
                  </button>
                  <span className="text-sm font-semibold">粉丝牌清理</span>
                  {medalsTotal > 0 && <span className="text-xs text-black/40">共 {medalsTotal} 个粉丝牌</span>}
                  <div className="ml-auto flex items-center gap-2">
                    <button onClick={() => loadMedals(1)} disabled={medalsLoading} className="shrink-0 rounded-full border border-black/15 px-3 py-1 text-xs text-black/60 hover:bg-gray-50 transition disabled:opacity-50">
                      <svg className={`w-3.5 h-3.5 inline-block mr-0.5 ${medalsLoading ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                      {medalsLoading ? "刷新中..." : "刷新"}
                    </button>
                  </div>
                </div>

                {/* 操作按钮 */}
                {medalsList.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => setShowMedalCleanConfirm(true)} disabled={medalsRemoving} className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50">
                      一键清理非舰粉丝牌
                    </button>
                    {medalsSelectMode ? (
                      <>
                        <button onClick={() => { setMedalsSelectMode(false); setMedalsSelected(new Set()); }} className="rounded-lg border border-black/15 bg-white px-3 py-1.5 text-xs text-black/70 hover:bg-gray-50 transition">取消</button>
                        {/* 按等级选择：选中全部（跨分页）中等级低于输入值的可删除粉丝牌 */}
                        <div className="flex items-center gap-1.5 rounded-lg border border-black/15 bg-white px-2.5 py-1 text-xs text-black/70">
                          <span>低于</span>
                          <input
                            type="number"
                            min={1}
                            max={99}
                            inputMode="numeric"
                            value={medalLevelInput}
                            onChange={(e) => setMedalLevelInput(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") selectMedalsBelowLevel(); }}
                            placeholder="10"
                            className="w-8 rounded border border-black/10 px-1 py-0.5 text-center text-xs appearance-none [-moz-appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none focus:outline-none focus:border-black/30"
                          />
                          <span>级</span>
                          <button
                            onClick={() => selectMedalsBelowLevel()}
                            disabled={medalsLoading || medalsRemoving}
                            className="rounded border border-black/15 px-2 py-0.5 text-xs text-black/70 hover:bg-gray-50 transition disabled:opacity-50"
                          >
                            选中
                          </button>
                        </div>
                        <button onClick={() => removeSelectedMedals()} disabled={medalsSelected.size === 0 || medalsRemoving} className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50">
                          {medalsRemoving ? "处理中..." : `移除选中 (${medalsSelected.size})`}
                        </button>
                      </>
                    ) : (
                      <button onClick={() => setMedalsSelectMode(true)} className="rounded-lg border border-black/15 bg-white px-3 py-1.5 text-xs text-black/70 hover:bg-gray-50 transition">选择</button>
                    )}
                  </div>
                )}

                {/* 粉丝牌列表 */}
                {medalsList.length > 0 ? (
                  <div className="space-y-2">
                    {medalsList.map((item) => {
                      const m = item.medal;
                      const guardLabel = m.guard_level === 1 ? "总督" : m.guard_level === 2 ? "提督" : m.guard_level === 3 ? "舰长" : null;
                      const isWearing = m.wearing_status === 1;
                      const isSelected = medalsSelected.has(m.medal_id);
                      const isInShip = !m.can_delete;
                      return (
                        <div
                          key={m.medal_id}
                          onClick={() => medalsSelectMode && m.can_delete && toggleMedalSelect(m.medal_id)}
                          className={`flex items-center gap-3 rounded-lg border p-3 transition ${isInShip ? "opacity-50 bg-black/5" : ""} ${medalsSelectMode && m.can_delete ? "cursor-pointer" : ""} ${isSelected ? "border-[#e74c3c] bg-red-50" : isWearing && !isInShip ? "border-[#00a1d6]/30 bg-[#eef3fb]" : "border-black/10 bg-white"}`}
                        >
                          {medalsSelectMode && (
                            <div className={`w-4 h-4 rounded border flex-shrink-0 flex items-center justify-center ${isInShip ? "border-black/10 bg-black/5" : isSelected ? "bg-[#e74c3c] border-[#e74c3c]" : "border-black/20"}`}>
                              {isSelected && <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
                            </div>
                          )}
                          <img src={fixImageUrl(item.anchor_info.avatar)} alt="" className="w-10 h-10 rounded-full flex-shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium truncate">{item.anchor_info.nick_name}</span>
                              {guardLabel && <span className="text-[10px] px-1 rounded bg-[#ffa500]/10 text-[#ffa500]">{guardLabel}</span>}
                              {isWearing && <span className="text-[10px] px-1 rounded bg-[#00a1d6]/10 text-[#00a1d6]">佩戴中</span>}
                              {item.superscript && <span className="text-[10px] text-[#e74c3c]">{item.superscript.content}</span>}
                            </div>
                            <div className="flex items-center gap-3 mt-1">
                              <span className="text-xs font-bold px-1.5 py-0.5 rounded" style={{ background: "linear-gradient(90deg, rgb(6, 21, 76), rgb(104, 136, 241))", color: "#fff" }}>
                                {m.medal_name} Lv.{m.level}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {isInShip && <span className="text-sm text-black/40">在舰不可删除</span>}
                            {m.can_delete && !medalsSelectMode && (
                              <button
                                onClick={(e) => { e.stopPropagation(); deleteMedal(m.medal_id); }}
                                disabled={medalsRemoving}
                                className="rounded-lg bg-[#e74c3c] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                              >
                                删除
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {medalsHasMore && (
                      <button
                        onClick={() => loadMedals(medalsPage + 1, true)}
                        disabled={medalsLoading}
                        className="w-full rounded-lg border border-black/10 bg-white py-2 text-xs text-black/50 hover:bg-black/5 transition disabled:opacity-50"
                      >
                        {medalsLoading ? "加载中..." : "加载更多"}
                      </button>
                    )}
                  </div>
                ) : (
                  medalsLoading ? (
                    <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/45">加载中...</div>
                  ) : (
                    <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">点击上方按钮加载粉丝牌列表</div>
                  )
                )}
              </div>
            )}

            {/* 助力主播 自动点赞 */}
            {activeModule === "screenshot" && toolsPage === "like" && (
              <div className="space-y-3">
                {/* 返回 + 操作栏 */}
                <div className="flex items-center gap-4">
                  <button onClick={() => { pushView(toolSourceModuleRef.current, "home"); setLikeList([]); }} className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 -ml-1 text-sm text-black/60 hover:bg-black/5 hover:text-black/90 transition active:scale-95">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                    返回
                  </button>
                  <span className="text-sm font-semibold">自动点赞</span>
                  <div className="ml-auto flex items-center gap-2">
                    <button onClick={loadLikeAnchors} disabled={likeLoading} className="shrink-0 rounded-full border border-black/15 px-3 py-1 text-xs text-black/60 hover:bg-gray-50 transition disabled:opacity-50">
                      <svg className={`w-3.5 h-3.5 inline-block mr-0.5 ${likeLoading ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                      {likeLoading ? "刷新中..." : "刷新"}
                    </button>
                  </div>
                </div>

                {/* 顶部提醒：今日还可为几位主播点赞（每账号每日最多 5 位/5000 赞） */}
                <div className={`rounded-lg border px-3 py-2 text-xs ${likedToday.size >= DAILY_ANCHOR_LIMIT ? "border-[#e74c3c]/20 bg-[#e74c3c]/10 text-[#e74c3c]" : "border-[#00a1d6]/20 bg-[#00a1d6]/10 text-[#00a1d6]"}`}>
                  {likedToday.size >= DAILY_ANCHOR_LIMIT ? (
                    <span className="font-medium">今日点赞已满（{likedToday.size}/{DAILY_ANCHOR_LIMIT}）</span>
                  ) : (
                    <span>
                      今日还可为 <b>{Math.max(DAILY_ANCHOR_LIMIT - likedToday.size, 0)}</b> 位主播点赞（每主播 1000 赞，每日上限 5000 赞）
                    </span>
                  )}
                </div>

                {/* 主播列表 */}
                {likeLoading && likeList.length === 0 ? (
                  <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">加载中...</div>
                ) : likeList.length > 0 ? (
                  <div className="space-y-1.5">
                    {likeList.map((anchor) => {
                      const liked = likedToday.has(anchor.uid);
                      const full = likedToday.size >= DAILY_ANCHOR_LIMIT;
                      const btnDisabled = likeLiking || liked || (full && !liked);
                      const btnText = liked ? "今日已点" : (full && !liked) ? "今日已满" : "点1000赞";
                      return (
                        <div key={anchor.uid} className="flex items-center gap-3 rounded-lg border border-black/10 bg-white p-2.5 transition">
                          <img src={fixImageUrl(anchor.face)} alt="" className="w-10 h-10 rounded-full flex-shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-medium truncate">{anchor.uname}</span>
                              <span className="text-[10px] px-1 rounded bg-[#00a1d6]/10 text-[#00a1d6] flex-shrink-0">直播中</span>
                            </div>
                            {anchor.title && <div className="text-[10px] text-black/35 truncate">{anchor.title}</div>}
                          </div>
                          <button
                            onClick={(e) => { e.stopPropagation(); likeOne(anchor); }}
                            disabled={btnDisabled}
                            className={`ml-auto flex-shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${btnDisabled ? "bg-black/10 text-black/40 cursor-not-allowed" : "bg-[#00a1d6] text-white hover:opacity-90"}`}
                          >
                            {btnText}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-xl border border-black/10 bg-white/80 p-8 text-center text-sm text-black/35">点击上方按钮加载主播列表</div>
                )}
              </div>
            )}

            {/* 自动抢天选福袋 */}
            {activeModule === "screenshot" && toolsPage === "lottery" && (
              <AutoLotteryPage
                onBack={() => pushView("screenshot", "home")}
              />
            )}

            {/* 多人接力PK医药费 */}
            {activeModule === "screenshot" && toolsPage === "medical" && (
              <MedicalFeeSettlement
                currentUid={currentAccount?.mid ?? 0}
                currentUname={currentAccount?.uname ?? ""}
                onBack={() => pushView(toolSourceModuleRef.current, "home")}
              />
            )}

        </div>
      </div>

      {/* 离线轻提示 toast */}
      {offlineToast && (
        <div className="fixed left-1/2 top-16 -translate-x-1/2 z-[99999] pointer-events-none">
          <div className="rounded-full bg-black/80 px-4 py-2 text-sm text-white shadow-lg backdrop-blur">
            {offlineToast}
          </div>
        </div>
      )}

      {/* 模拟页 - B站直播送礼模拟器入口 */}
      <div style={{ display: activeModule === "pending" ? "block" : "none" }}>
        <div className="content-wrapper px-2 min-w-0 py-3">
          <div className="rounded-xl border border-black/10 bg-white/85 p-6 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
            <div className="text-center mb-6">
              <h2 className="text-xl font-semibold text-black/80 mb-2">B站直播模拟器</h2>
              <p className="text-sm text-black/50 leading-relaxed whitespace-pre-line">
                {"开启神豪模式，所有礼物随便送，合成活动随便玩😄\n输入主播UID，可以加载真实直播画面作为背景"}
              </p>
            </div>

            {/* UID 输入 */}
            <div className="mb-4">
              <input
                value={simUidInput}
                onChange={(e) => setSimUidInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !simLoading) {
                    enterSimulator(simUidInput.trim() ? Number(simUidInput.trim()) : 0);
                  }
                }}
                placeholder="输入主播UID（可选）"
                className="w-full px-4 py-3 rounded-xl border border-black/10 bg-white text-base text-black/80 focus:outline-none focus:border-[#FF6699] focus:ring-2 focus:ring-pink-100 transition-all"
              />
              {simError && (
                <p className="mt-2 text-sm text-red-500">{simError}</p>
              )}
              <button
                onClick={() => {
                  if (!simLoading) {
                    enterSimulator(simUidInput.trim() ? Number(simUidInput.trim()) : 0);
                  }
                }}
                disabled={simLoading}
                className="w-full mt-3 bg-gradient-to-r from-[#555] to-[#333] text-white text-base font-medium py-3 px-6 rounded-lg shadow-md active:scale-98 transition-all disabled:opacity-50"
              >
                {simLoading ? "加载中..." : "进入模拟器"}
              </button>
              {/* 静音开关 */}
              <button
                onClick={() => {
                  const next = !simMuted;
                  setSimMuted(next);
                  localStorage.setItem("sim_muted", String(next));
                }}
                className="w-full mt-2 flex items-center justify-center gap-2 py-2 px-4 rounded-lg border border-black/10 bg-white/60 text-sm text-black/60 active:scale-98 transition-all"
              >
                <VolumeIcon muted={simMuted} className="w-4 h-4" />
                <span>{simMuted ? "直播静音（点击开启）" : "直播声音已开启（点击静音）"}</span>
              </button>
            </div>

            {/* 历史记录 */}
            {simHistory.length > 0 && (
              <div className="mb-6">
                <p className="text-sm text-black/40 mb-2 font-medium">历史记录</p>
                <div className="flex flex-wrap gap-2">
                  {simHistory.map((entry) => (
                    <button
                      key={entry.uid}
                      onClick={() => enterSimulatorByHistory(entry)}
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium text-white shadow-sm active:scale-95 transition-all"
                      style={{ backgroundColor: getBadgeColor(entry.uid) }}
                    >
                      {entry.face && (
                        <img src={entry.face} alt="" className="w-6 h-6 rounded-full object-cover" />
                      )}
                      <span className="pr-1">{entry.uname}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 免责声明 */}
            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 mb-6">
              <div className="text-xs text-yellow-800/80 leading-relaxed">
                <p className="font-medium mb-1 text-center">免责声明</p>
                <ul className="list-disc list-inside space-y-0.5 text-yellow-700/80 px-1">
                  <li>仅为UI/动画演示，无任何实际送礼功能</li>
                  <li>不会扣除真实电池，花费均为本地模拟</li>
                  <li>礼物图标、动画特效版权归B站所有</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>

      </div> {/* End of scrollable content area */}

      {/* iOS 苹果风格悬浮底部托盘导航栏（fixed 定位相对视口，无需 Portal 绕过 transform）
          「粉丝→合成→活动模拟器」的全屏查看器 z-[80] 低于托盘的 9999，
          打开时若仍渲染托盘，它会浮在模拟器页面之上，因此这里直接隐藏。 */}
      {!moniqiViewerOpen && !showPayHistoryGuide && (
        <BottomDock
          tabs={[
            { key: "fans", label: "粉丝" },
            // 无论是否主播账号都显示"主播"选项卡：WEB 端/无直播间账号点进去看下载引导提示
            { key: "anchor" as const, label: "主播" },
            { key: "pending", label: "模拟" },
            { key: "help", label: "帮助" },
          ]}
          activeKey={dockTab}
          onChange={handleDockChange}
        />
      )}

      {/* 礼物清单保存图片弹窗 */}
      {showGiftSaveModal && monthGiftSummaryNew.length > 0 && (
        <GiftSaveModal
          gifts={monthGiftSummaryNew}
          userName={currentAccount?.uname ?? currentAccount?.mid?.toString() ?? "未知用户"}
          dateRange={giftSearchName ? "全部" : selectedMonth
            ? `${selectedMonth.slice(0, 4)}.${selectedMonth.slice(4, 6)}${selectedDay !== null ? `.${selectedDay}` : ""}`
            : "全部"}
          anchorName={giftSearchName ? "全部主播" : overviewAnchor ? (overviewAnchors.find((a) => a.ruid === Number(overviewAnchor))?.rname ?? "") : "全部主播"}
          anchorCount={overviewAnchors.length}
          selectedMonth={giftSearchName ? null : selectedMonth}
          selectedDay={giftSearchName ? null : selectedDay}
          actualDateRange={giftSearchName ? null : actualDateRange}
          onClose={() => setShowGiftSaveModal(false)}
        />
      )}

      {/* 头像气泡分布图 */}
      {bubbleChartData && (
        <AvatarBubbleChart
          items={bubbleChartData.items}
          title={bubbleChartData.title}
          loading={bubbleChartData.loading}
          loadingText={bubbleChartData.loadingText}
          onClose={() => setBubbleChartData(null)}
        />
      )}

      {/* 主播城堡清单弹窗（粉丝页"心动盲盒"礼品明细中的"主播清单"入口） */}
      {showCastleModal && castleAnchorStats && (
        <CastleAnchorListModal
          castleStats={castleAnchorStats}
          castleGift={selectedCastleGift}
          faces={anchorFaces}
          onClose={() => setShowCastleModal(false)}
        />
      )}

      {/* 复活曲截图查看器（APP 内 iframe 打开，服务器不可达时自绘错误面板） */}
      {screenshotOpen && (
        <ScreenshotViewer
          url={screenshotUrl}
          onBack={() => setScreenshotOpen(false)}
        />
      )}

      {/* B站直播送礼模拟器 */}
      {simulatorOpen && (
        <BiliSimulator
          onBack={() => setSimulatorOpen(false)}
          userName={currentAccount?.uname ?? currentAccount?.mid?.toString() ?? "我"}
          userFace={fixImageUrl(currentAccount?.face ?? "")}
          streamerInfo={currentStreamer}
          muted={simMuted}
        />
      )}

      {/* 合成活动"黑抽" - 真实活动页面的 UID 输入+风险确认模态框 */}
      <RealActivityModal
        isOpen={realActivityModalOpen}
        onClose={() => setRealActivityModalOpen(false)}
        activityUrlTemplate={realActivityUrl}
      />

      {/* 「模拟器」按钮：软件内全屏打开 /moniqi（顶栏样式与「全站榜」一致：链接地址 + 复制分享） */}
      {moniqiViewerOpen && (
        <InAppWebViewer
          path="/moniqi"
          title="活动模拟器"
          displayUrl="bili-bili.icu/moniqi"
          shareUrl="https://bili-bili.icu/moniqi"
          onBack={() => setMoniqiViewerOpen(false)}
        />
      )}

      {/* 冷启动自动领取年度大会员 B币 并兑换电池成功的提醒框 */}
      {yearVipAutoNotice && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/30 backdrop-blur-sm px-4" onClick={() => setYearVipAutoNotice("")}>
          <div className="w-full max-w-sm rounded-2xl bg-white/95 p-6 shadow-[0_20px_80px_rgba(31,28,23,0.25)]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <span className="text-3xl">🎁</span>
              <h3 className="text-base font-bold text-black/85">年度大会员 B币 已自动处理</h3>
            </div>
            <p className="mt-3 text-sm text-black/60 leading-relaxed">{yearVipAutoNotice}</p>
            <button
              onClick={() => setYearVipAutoNotice("")}
              className="mt-5 w-full rounded-xl bg-[#00a1d6] py-2.5 text-sm font-medium text-white hover:opacity-90 transition active:scale-[0.98]"
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {/* 抽奖页面：登录账号可抽奖（中奖率 1/n，奖品为一个月舰长）；服务器账号入口已置灰，此处兜底 */}
      {lotteryOpen && (
        <LotteryPage
          mid={currentAccount?.mid ?? 0}
          uname={currentAccount?.uname ?? ""}
          isServerAccount={serverAccount}
          entrySource={lotteryEntrySource}
          onBack={() => setLotteryOpen(false)}
        />
      )}
    </main>
  );
}