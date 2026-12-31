"use client";

import { useState, useEffect, useRef, useMemo, memo, Fragment, type MutableRefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BarChart, Bar, XAxis, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { toPng } from "html-to-image";
import { isMobileDevice } from "@/lib/device";
import { serverApiUrl, pageUrl } from "@/lib/server-api";
import { dataFetch, type FetchProgress } from "@/lib/client-fetch";
import { BLIND_BOX_CONFIG } from "@/lib/config";
import { ensureGiftCatalogLoaded, getGiftImgByName } from "@/lib/gift-catalog-client";
import { buildGiftSummary } from "@/lib/gift-summary";
import { getPlatform, isWindowsDisplaySupported } from "@/lib/platform";
import { uploadAnchorLeaderboardNow } from "@/lib/leaderboard-report";
import { cancelAnchorGiftsFetch } from "@/lib/anchor-gifts-client";
import AvatarBubbleChart, { type BubbleItem } from "@/components/AvatarBubbleChart";
import GiftScreenshotPanel from "@/components/GiftScreenshotPanel";
import LeaderboardLink from "@/components/LeaderboardLink";
import GiftReplayPanel from "@/components/GiftReplayPanel";
import RawRecordPanel from "@/components/RawRecordPanel";
import PieTooltip from "@/components/PieTooltip";
import DisplayPanel from "@/components/display/DisplayPanel";
import ActivityLotteryCard from "@/components/ActivityLotteryCard";
import { showToast as showGlobalToast } from "@/lib/toast";
import { saveMobileOrDownload } from "@/lib/save-image";
import { saveToMaterialFolder, usesOutputFolder } from "@/lib/output-folder";
import FolderIconButton from "@/components/FolderIconButton";
import Dropdown from "@/components/Dropdown";
import InfoHint from "@/components/InfoHint";
import ChartFullscreenModal from "@/components/ChartFullscreenModal";

/** 主播盲盒卡片主题（与粉丝盲盒卡片保持一致的视觉风格） */
const ANCHOR_BLIND_BOX_THEMES = [
  { header: "bg-rose-300 text-rose-950 border-rose-400", accent: "bg-rose-300 text-rose-950" },
  { header: "bg-lime-300 text-lime-950 border-lime-400", accent: "bg-lime-300 text-lime-950" },
  { header: "bg-amber-300 text-amber-950 border-amber-400", accent: "bg-amber-300 text-amber-950" },
  { header: "bg-violet-300 text-violet-950 border-violet-400", accent: "bg-violet-300 text-violet-950" },
  { header: "bg-emerald-300 text-emerald-950 border-emerald-400", accent: "bg-emerald-300 text-emerald-950" },
  { header: "bg-pink-300 text-pink-950 border-pink-400", accent: "bg-pink-300 text-pink-950" },
  { header: "bg-yellow-300 text-yellow-950 border-yellow-400", accent: "bg-yellow-300 text-yellow-950" },
  { header: "bg-green-300 text-green-950 border-green-400", accent: "bg-green-300 text-green-950" },
] as const;
const XINDONG_THEME = ANCHOR_BLIND_BOX_THEMES[0];
const LUCKY_THEME = { header: "bg-[#92D050] text-gray-900 border-[#7DB843]", accent: "bg-[#92D050] text-gray-900" } as const;
const PURPLE_THEME = ANCHOR_BLIND_BOX_THEMES[3];
const YELLOW_THEME = ANCHOR_BLIND_BOX_THEMES[2];
/** “全部盲盒”卡片整体使用黑色主题 */
const ALL_BOXES_THEME = {
  header: "bg-black text-white border-black",
  accent: "bg-black text-white",
} as const;
function themeForAnchorBox(id: number, idx: number) {
  if (id === 32251) return XINDONG_THEME;
  if (id === 35206) return LUCKY_THEME;
  if (idx === 0) return PURPLE_THEME;
  const t = ANCHOR_BLIND_BOX_THEMES[idx % ANCHOR_BLIND_BOX_THEMES.length];
  return t === PURPLE_THEME ? YELLOW_THEME : t;
}

/** 每张盲盒卡片独立的时间段/粉丝筛选 */
type BlindBoxCardFilter = { dateRange: string; fan: string };
/** “全部盲盒”卡片的特殊 key */
const ALL_BOXES_KEY = 0;

type AnchorGiftRecord = {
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

/** 单个盲盒的盈亏数据（卡片与"全部盲盒"统计共用同一结构） */
type AnchorBlindBoxProfit = {
  gift_id: number;
  name: string;
  drawCount: number;
  totalHamster: number;
  cost: number;
  profit: number;
  gifts: Array<{ gift_id: number; name: string; num: number; hamster: number; img: string; price?: number }>;
  img: string;
  blindPrice: number;
  anchors: Array<{ ruid: number; rname: string; count: number }>;
  dateRange: { start: string; end: string } | null;
  castleFans: Array<{ uid: number; uname: string; face: string; count: number; records: string[] }>;
};

type AnchorStats = {
  totalHamster: number;
  totalCount: number;
  giftTypes: number;
  fanCount: number;
  dateRange: { start: string; end: string } | null;
  monthlyData: Array<{ month: string; hamster: number; count: number }>;
  fanDistribution: Array<{ uid: number; uname: string; hamster: number }>;
  giftSummary: Array<{ gift_id: number; name: string; num: number; hamster: number; img: string }>;
  records: AnchorGiftRecord[];
  yesterdayAvailable?: boolean;
  blindBoxProfit?: {
    gift_id: number;
    name: string;
    drawCount: number;
    totalHamster: number;
    cost: number;
    profit: number;
    gifts: Array<{ gift_id: number; name: string; num: number; hamster: number }>;
    img: string;
  };
  /** admin「卡片」勾选的盲盒：单独作为一个卡片显示 */
  blindBoxProfits?: Array<AnchorBlindBoxProfit>;
  /** admin「盈亏」勾选的盲盒：纳入"全部盲盒"卡片统计与下拉框（与卡片列表独立） */
  blindBoxProfitStats?: Array<AnchorBlindBoxProfit>;
  otherStats?: {
    dayStats: { totalDays: number; maxConsecutiveDays: number };
    fanStats: Array<{
      uid: number;
      uname: string;
      totalDays: number;
      maxConsecutiveDays: number;
      consecutiveStart: string;
      consecutiveEnd: string;
    }>;
  };
};

function fixImageUrl(url: string): string {
  if (!url) return "";
  return url.replace(/^\/\//, "https://").replace(/^http:/, "https:");
}

/**
 * 活动素材链接 → 实际请求地址。
 * 管理员在 admin 页「上传本地文件」的素材存的是服务器相对路径（/api/admin/material?f=...），
 * Tauri 模式下前端与服务器不同源，必须拼上服务器地址；远程链接则沿用 fixImageUrl。
 */
function materialSrcUrl(url: string): string {
  if (!url) return "";
  if (url.startsWith("/")) return serverApiUrl(url);
  return fixImageUrl(url);
}

function formatCoinsShort(coins: number): string {
  if (coins === 0) return "0";
  if (coins >= 10000) return `${(coins / 10000).toFixed(1)}万`;
  // 小于1万显示完整数位，去掉小数位（如 321.5 -> 321）
  return String(Math.floor(coins));
}

function formatBattery(hamster: number): string {
  // 换算关系：1电池 = 100 Hamster；满10万以"万"为单位显示1位小数
  const battery = Math.round(hamster / 100);
  if (battery >= 100000) return `${(battery / 10000).toFixed(1)}万`;
  return String(battery);
}

function monthLabel(ym: string) {
  if (!ym || ym.length < 6) return ym;
  return ym.slice(0, 4) + "." + ym.slice(4, 6);
}

function GiftSaveModal({
  gifts,
  onClose,
  totalTypes,
  totalCount,
  totalHamster,
  dateRangeStr,
  fanName,
}: {
  gifts: Array<{ gift_id: number; name: string; num: number; hamster: number; img: string }>;
  onClose: () => void;
  totalTypes: number;
  totalCount: number;
  totalHamster: number;
  dateRangeStr: string;
  fanName: string;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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
    if (res === "fallback") {
      showGlobalToast("未保存到相册，请长按上方图片保存");
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      {/* 隐藏的卡片用于生成图片 - 使用绝对定位移出视口而非display:none */}
      <div style={{ position: "absolute", left: "-9999px", top: "-9999px" }}>
        <div ref={cardRef} className="inline-flex flex-col rounded-lg overflow-hidden shadow-2xl">
          {/* w-0 min-w-full: width=0 让标题不撑开卡片宽度；min-w-full 让它拉伸到由礼物网格决定的卡片宽度 */}
          <div className="w-0 min-w-full bg-gradient-to-br from-[#1f1c17] via-[#2d2a24] to-[#3d3a34] px-6 pt-8 pb-6 text-white">
            <div className="text-sm leading-relaxed text-white/80 break-words">
              {dateRangeStr && <>{dateRangeStr} </>}
              收到{fanName ? <> <span className="font-bold text-white">{fanName}</span> 的</> : ""}{" "}
              <span className="font-bold text-white">{totalTypes}</span> 种共{" "}
              <span className="font-bold text-white">{totalCount}</span> 个礼物，收益{" "}
              <span className="font-bold text-white">{formatBattery(totalHamster)}</span> 电池
            </div>
          </div>
          <div className="bg-white px-6 py-5">
            <div className="grid grid-cols-3 gap-x-4 gap-y-2">
              {gifts.slice(0, 59).map((g) => (
                <div key={g.gift_id} className="flex items-center gap-1.5 text-sm py-1">
                  {g.img && <img src={fixImageUrl(g.img)} alt="" className="w-5 h-5 rounded flex-shrink-0" crossOrigin="anonymous" />}
                  <span className="truncate text-black/70 text-xs">{g.name} ×{g.num}</span>
                </div>
              ))}
              {gifts.length > 59 && (
                <div className="flex items-center gap-1.5 text-sm py-1">
                  <span className="truncate text-black/40 text-xs">...</span>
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
    </div>,
    document.body
  );
}

const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 解析 "2026-07-23 16:30:24" 并格式化展示日期（周几 + 时间） */
function formatCastleTime(time: string): { date: string; weekday: string; time: string } {
  const [datePart, timePart] = time.split(" ");
  const d = new Date(datePart.replace(/-/g, "/"));
  const weekday = WEEKDAY_CN[d.getDay()];
  return { date: datePart, weekday, time: timePart ?? "00:00:00" };
}

/** 粉丝城堡清单模态框：统计每个粉丝开出的城堡数量，可展开查看每次开城堡的详细记录 */
function CastleStatModal({
  fans,
  fanFaces,
  onClose,
}: {
  boxName: string;
  fans: Array<{ uid: number; uname: string; face: string; count: number; records: string[] }>;
  fanFaces: Record<number, string>;
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [closing, setClosing] = useState(false);
  const toggle = (uid: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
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
          <div className="font-bold text-base">粉丝城堡清单</div>
          <button onClick={close} className="w-7 h-7 rounded-full bg-black/5 hover:bg-black/10 text-black/60 text-lg leading-none flex items-center justify-center">✕</button>
        </div>
        <div className="overflow-y-auto">
          {fans.length === 0 ? (
            <div className="p-6 text-center text-sm text-black/40">该时间段内暂无城堡记录</div>
          ) : (
            fans.map((fan) => {
              const isOpen = expanded.has(fan.uid);
              return (
                <div key={fan.uid} className="border-b border-black/5">
                  <button
                    onClick={() => toggle(fan.uid)}
                    className="w-full px-4 py-2.5 flex items-center gap-2 hover:bg-black/[0.03] transition"
                  >
                    <span className={`text-[10px] text-black/50 transition-transform ${isOpen ? "rotate-90" : ""}`}>▶</span>
                    {(() => {
                      // 头像优先用 fan.face；其次用已缓存的 fanFaces。没有真实头像时留空白（不显示首字母），
                      // 等异步取到头像后由 <img> 渐进加载出来。
                      const face = fan.face || fanFaces[fan.uid];
                      return face ? (
                        <img src={fixImageUrl(face)} alt="" className="w-7 h-7 rounded-full object-cover flex-shrink-0" />
                      ) : (
                        <div className="w-7 h-7 rounded-full bg-black/10 flex-shrink-0" />
                      );
                    })()}
                    <span className="flex-1 text-left text-sm font-medium truncate">{fan.uname}</span>
                    <span className="text-xs font-medium text-black/75">{fan.count}个</span>
                  </button>
                  {isOpen && (
                    <div className="px-6 pb-3">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="text-black/45 text-left">
                            <th className="py-1 pr-2 w-[12%]">序号</th>
                            <th className="py-1 pr-2 w-[34%]">日期</th>
                            <th className="py-1 pr-2 w-[22%]">周几</th>
                            <th className="py-1 w-[32%]">时间</th>
                          </tr>
                        </thead>
                        <tbody>
                          {fan.records.map((t, i) => {
                            const f = formatCastleTime(t);
                            return (
                              <tr key={i} className="border-t border-black/5">
                                <td className="py-1.5 pr-2 text-black/50">{i + 1}</td>
                                <td className="py-1.5 pr-2">{f.date}</td>
                                <td className="py-1.5 pr-2 text-black/65">{f.weekday}</td>
                                <td className="py-1.5">{f.time}</td>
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

const AnchorDataModule = memo(function AnchorDataModule({
  anchorName = "",
  anchorFace = "",
  mid = 0,
  uname = "",
  /** 「其他」tab「活动素材下载」素材列表（由父组件从 /api/config 拉取后透传） */
  activityMaterials = [],
  isServerAccount = false,
  /** 页面统一刷新信号：true=全局正在同步（粉丝+主播一起刷），按钮显示三点动画 */
  syncing = false,
  /** 页面级最后一次刷新时间（父组件维护，所有模块共享），按钮空闲时显示 */
  lastRefreshTime = "",
  /** 本机是否持有该账号的 B站 登录凭证；无凭证时按钮禁用 */
  isLocalAccount = true,
  onFetchRequest = null,
  /** 点击顶部绿色刷新按钮时触发（由父组件提供的统一刷新入口，含粉丝+主播+统计） */
  onRefresh,
  /** 轻量 toast 提示 */
  showToast,
  /** 收益拉取进度上报（透传给父级全屏遮罩：首次初始化时遮罩全程显示"获取主播收益"进度） */
  onFetchProgress = undefined,
  /** 无收益判定回调（响应 noRevenue=true 时触发，父级据此立即隐藏"主播"选项卡） */
  onNoRevenue,
  /** 「其他」tab 额外内容（从帮助页迁移过来的工具卡片），渲染在「活动素材下载」之后 */
  otherToolsExtra,
  /** 父级 ref：注册「中止流水获取」回调，供全屏遮罩上的中止按钮调用 */
  abortRef = null,
}: {
  anchorName?: string;
  anchorFace?: string;
  mid?: number;
  uname?: string;
  /** 「其他」tab「活动素材下载」素材列表 */
  activityMaterials?: { name: string; url: string }[];
  /** 是否为服务器收集账号：本机无登录凭证，仅可查看；顶部显示提示横幅 */
  isServerAccount?: boolean;
  /** 页面统一刷新信号：true=全局正在同步（粉丝+主播一起刷），按钮显示三点动画 */
  syncing?: boolean;
  /** 页面级最后一次刷新时间（父组件维护，所有模块共享） */
  lastRefreshTime?: string;
  /** 本机是否持有该账号的 B站 登录凭证；无凭证时按钮禁用 */
  isLocalAccount?: boolean;
  /** 父级 ref：页面统一刷新时调用本组件 fetchData，使收益数据随页面一起更新 */
  onFetchRequest?: MutableRefObject<(() => Promise<void>) | null> | null;
  /** 点击顶部绿色刷新按钮时触发（由父组件提供的统一刷新入口） */
  onRefresh?: () => void;
  /** toast 提示 */
  showToast?: (msg: string) => void;
  /** 收益拉取进度上报（透传给父级全屏遮罩） */
  onFetchProgress?: (p: FetchProgress | null) => void;
  /** 无收益判定回调（响应 noRevenue=true 时触发，父级据此立即隐藏"主播"选项卡） */
  onNoRevenue?: () => void;
  /** 「其他」tab 额外内容（从帮助页迁移过来的工具卡片），渲染在「活动素材下载」之后 */
  otherToolsExtra?: ReactNode;
  /** 父级 ref：注册「中止流水获取」回调（全屏遮罩使用） */
  abortRef?: MutableRefObject<(() => void) | null> | null;
}) {
  const [stats, setStats] = useState<AnchorStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"revenue" | "blindbox" | "display" | "gift_screenshot" | "other">("revenue");
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  // 月度统计柱状图全屏模态框
  const [monthlyChartFullscreen, setMonthlyChartFullscreen] = useState(false);
  // 最新记录折叠状态：默认只显示最新 1 条
  const [recentExpanded, setRecentExpanded] = useState(false);
  const [selectedFan, setSelectedFan] = useState<string>("");
  const [showGiftSaveModal, setShowGiftSaveModal] = useState(false);
  // 礼物清单搜索：选中的礼物名称（null=未选中，按粉丝/月份/日期筛选显示）
  const [giftSearchName, setGiftSearchName] = useState<string | null>(null);
  const [giftSearchText, setGiftSearchText] = useState("");
  const [giftSearchOpen, setGiftSearchOpen] = useState(false);
  // 活动素材下载：正在下载的素材索引 / 移动端保存失败时的预览（供长按保存）
  const [downloadingMaterial, setDownloadingMaterial] = useState<number | null>(null);
  const [materialPreview, setMaterialPreview] = useState<{ url: string; name: string } | null>(null);
  // 素材下载次数（url → 次数）：与 /sucai 公开页共享服务器累计，打开模块时拉取
  const [materialClicks, setMaterialClicks] = useState<Record<string, number>>({});
  useEffect(() => {
    let alive = true;
    fetch(serverApiUrl("/api/materials/click"), { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (alive && json?.code === 0 && json.data && typeof json.data === "object") {
          setMaterialClicks(json.data as Record<string, number>);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const [authError, setAuthError] = useState<string | null>(null);
  // 中止流水获取：Web/服务器模式用 AbortController 掐断请求，桌面端用模块级取消标记
  const abortCtlRef = useRef<AbortController | null>(null);
  const abortedRef = useRef(false);
  // 撞到 B站 412 限流时的提示：说明已抓多少、还剩多少个月份待补
  const [quotaHint, setQuotaHint] = useState<string | null>(null);
  // 每张盲盒卡片独立的时间段/粉丝筛选（key 为盲盒 gift_id，"全部盲盒"卡片用 ALL_BOXES_KEY）
  const [blindBoxFilters, setBlindBoxFilters] = useState<Record<number, BlindBoxCardFilter>>({});
  // 当前正在刷新数据的卡片 id（仅该卡片标题旁显示转圈）
  const [refreshingBoxId, setRefreshingBoxId] = useState<number | null>(null);
  const getBlindBoxFilter = (boxId: number): BlindBoxCardFilter =>
    blindBoxFilters[boxId] ?? { dateRange: "all", fan: "" };
  // 保存完整粉丝列表（不受筛选影响），用于下拉框始终显示全部粉丝
  const [fullBlindBoxAnchors, setFullBlindBoxAnchors] = useState<Record<number, Array<{ ruid: number; rname: string; count: number }>>>({});
  // 盲盒盈亏独立数据（与收入统计解耦，互不影响）
  // blindBoxProfits = admin「卡片」勾选的盲盒（单独成卡片）；blindBoxProfitStats = admin「盈亏」勾选的盲盒（"全部盲盒"统计）
  const [blindBoxProfits, setBlindBoxProfits] = useState<AnchorStats["blindBoxProfits"]>(undefined);
  const [blindBoxProfitStats, setBlindBoxProfitStats] = useState<AnchorStats["blindBoxProfitStats"]>(undefined);
  const [yesterdayAvailable, setYesterdayAvailable] = useState(true); // 礼物截图面板使用；盲盒页面已不再展示昨日
  // 浪漫城堡统计模态框：选中"所有粉丝"时点击心动盲盒内城堡行打开
  const [castleModal, setCastleModal] = useState<{ name: string; fans: NonNullable<AnchorStats["blindBoxProfits"]>[number]["castleFans"] } | null>(null);
  // "全部盲盒"卡片：下拉选"全部盲盒合计"或指定盲盒（值为盲盒 gift_id）
  const [allBoxFilter, setAllBoxFilter] = useState<string>("");
  // 选"全部盲盒"时，记录已展开的盲盒分组（默认全部折叠；选单个盲盒时不启用折叠）
  const [openBoxGroups, setOpenBoxGroups] = useState<Set<number>>(new Set());
  const [fanBubbleData, setFanBubbleData] = useState<{ items: BubbleItem[]; title: string; loading?: boolean; loadingText?: string } | null>(null);
  const [fanFaces, setFanFaces] = useState<Record<number, string>>({});
  // 饼图选中状态（移动端）：记录选中的扇形(chart+index)与点击位置，只有选中时才显示提示框（与粉丝/消费页一致）
  const [pieActive, setPieActive] = useState<{ chart: "all" | "period"; index: number } | null>(null);
  const [pieTipPos, setPieTipPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  // 挂载标记：避免在渲染分支中直接使用 isMobileDevice() 造成 SSR/客户端不一致（Hydration 报错）
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const pieIsMobile = mounted && isMobileDevice();

  /** 活动抽奖门槛：近30天流水（电池），由本地主播收益记录计算（1 电池 = 100 金仓鼠） */
  const activityRevenue30d = useMemo(() => {
    const records = stats?.records ?? [];
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    let hamster = 0;
    for (const r of records) {
      const ts = new Date(String(r.time).replace(" ", "T") + "+08:00").getTime();
      if (!Number.isFinite(ts) || ts < cutoff) continue;
      hamster += Number(r.hamster) || 0;
    }
    return Math.floor(hamster / 100);
  }, [stats?.records]);

  // 展示（投屏）仅 Windows 桌面 Tauri 可用；非 Windows（Web/Android/iOS 等）不显示"展示"tab 与面板
  const [displaySupported, setDisplaySupported] = useState(false);
  useEffect(() => {
    let alive = true;
    getPlatform()
      .then((p) => {
        if (alive) setDisplaySupported(isWindowsDisplaySupported(p));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // 「活动素材下载」标题旁的文件夹图标：仅电脑端（Windows 桌面客户端）显示——
  // 只有桌面端有可打开的素材下载文件夹（Web/移动端不显示，避免点了报错）
  const [materialFolderSupported, setMaterialFolderSupported] = useState(false);
  useEffect(() => {
    let alive = true;
    usesOutputFolder()
      .then((ok) => {
        if (alive) setMaterialFolderSupported(ok);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // 防重入锁：避免 StrictMode 双调用 / 父组件刷新导致 fetchData 并发重复拉取
  const fetchingRef = useRef(false);
  // 缓存快显只执行一次（挂载/账号 key 变更），避免重复读取本地
  const cacheShownRef = useRef(false);

  // 每次渲染把最新 fetchData 注册到父级 ref，供页面统一刷新时调用（收益随页面一起更新）
  // 加载时机完全由父组件掌控：初始化 loadAllData → finishRefresh、绿色刷新按钮 → refreshData → finishRefresh、
  // 以及切换到 anchor 标签时兜底触发。组件自身不做自加载，避免与父组件触发重复请求。
  useEffect(() => {
    if (onFetchRequest) {
      onFetchRequest.current = fetchData;
    }
  });

  // 挂载即用本地缓存快速填充主播页统计（fast 路径只读本地、不拉 B站、无遮罩）。
  // 关键：若等父级完整启动序列（首次 fetchData accounts+pay-record 约1-2s）结束才由 finishRefresh
  // 触发缓存填充，首次显示会出现 ~2s 空白。此处提前到组件一挂载就填充，空白即可消除。
  useEffect(() => {
    if (!cacheShownRef.current) {
      cacheShownRef.current = true;
      loadCachedStats();
    }
    // 仅在挂载/账号 key 变更时执行一次，避免重复填充
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 仅从本地缓存立即展示主播统计（不拉 B站、不涉网络等待）；常规拉取完成后会静默覆盖为最新。 */
  async function loadCachedStats() {
    try {
      const cachedRes = await dataFetch("/api/anchor/gifts?fast=1", { cache: "no-store" });
      const cachedData = await cachedRes.json();
      if (cachedData.code === 0 && cachedData.data) {
        setStats(cachedData.data);
        setYesterdayAvailable(cachedData.data.yesterdayAvailable ?? true);
        setBlindBoxProfits(cachedData.data.blindBoxProfits);
        setBlindBoxProfitStats(cachedData.data.blindBoxProfitStats);
        if (cachedData.data.blindBoxProfits) {
          const anchors: Record<number, Array<{ ruid: number; rname: string; count: number }>> = {};
          for (const bb of cachedData.data.blindBoxProfits) {
            anchors[bb.gift_id] = bb.anchors;
          }
          setFullBlindBoxAnchors(anchors);
        }
      }
    } catch {
      // 快速读取本地缓存失败则忽略，走常规拉取
    }
  }

  const todayDisabledHint = "今日数据只在电脑端有，本机所有时间段数据都不包含今日的";

  /** 切换时间段/粉丝后重新拉取盲盒数据；仅更新当前卡片对应的数据 */
  async function refreshBlindBox(boxId: number, url: string) {
    setRefreshingBoxId(boxId);
    try {
      const res = await dataFetch(url, { cache: "no-store" });
      const data = await res.json();
      if (data.code === 0 && data.data) {
        if (boxId === ALL_BOXES_KEY) {
          // “全部盲盒”卡片只更新自身统计，不动上方单独卡片
          setBlindBoxProfitStats(data.data.blindBoxProfitStats);
        } else {
          // 单卡片只替换 blindBoxProfits 中对应的一项，不动“全部盲盒”统计
          const next = (data.data.blindBoxProfits as AnchorStats["blindBoxProfits"])?.find(
            (item) => item.gift_id === boxId,
          );
          if (next) {
            setBlindBoxProfits((prev) =>
              prev ? prev.map((item) => (item.gift_id === boxId ? next : item)) : prev,
            );
          }
        }
      }
    } finally {
      setRefreshingBoxId(null);
    }
  }

  // 向父级注册中止回调：点击全屏遮罩上的「中止」后立即停止本轮流水拉取，
  // 并把账号按"非主播"处理（父级隐藏主播入口并展示已有的非主播提醒）。
  useEffect(() => {
    if (!abortRef) return;
    abortRef.current = () => {
      abortedRef.current = true;
      abortCtlRef.current?.abort();
      cancelAnchorGiftsFetch();
      setStats(null);
      setQuotaHint(null);
      setAuthError(null);
      onFetchProgress?.(null);
      onNoRevenue?.();
    };
    return () => {
      abortRef.current = null;
    };
  }, [abortRef, onFetchProgress, onNoRevenue]);

  async function fetchData() {
    if (fetchingRef.current) {
      console.log("[AnchorGifts] 已有拉取进行中，跳过重复请求");
      return;
    }
    fetchingRef.current = true;
    setLoading(true);
    setAuthError(null);
    // 统一起始提示：进度直接透传给父级全屏遮罩（dataFetch 只在真正拉取月份时才有回调，
    // 前置一个起始提示，避免遮罩中途空着）
    const startHint = { text: "正在获取主播收益...", ratio: undefined, anchorGift: true } as const;
    onFetchProgress?.(startHint);
    // 重置盲盒筛选条件
    setBlindBoxFilters({});
    // 登录触发的全量探测标记：扫码登录跳转主页时由 /login 页写入，仅消费一次。
    // 置位时向收益接口传 probe=true，仅在该账号 roomStatus=1 时做一次有容错的全量探测；
    // 冷启动/绿色刷新（无此标记）不做全量探测，避免对无收益账号反复试探。
    // （读取放在 try 外，保证 catch 分支也能访问 restoreProbeFlag）
    const probe = typeof window !== "undefined" && localStorage.getItem("bili_live_anchor_probe") === "1";
    if (probe) localStorage.removeItem("bili_live_anchor_probe");
    // probe 标记在请求前已消费：若本次请求失败（网络中断、非 code=0），
    // 必须写回标记，否则下次刷新走 refresh=true 非 probe 分支会因无数据基线 skipFetch 返回 0，
    // 表现为"重建/首次初始化后界面仍显示 0"。成功或 needs-relogin 时不写回。
    const restoreProbeFlag = () => {
      if (probe) localStorage.setItem("bili_live_anchor_probe", "1");
    };
    abortedRef.current = false;
    const controller = new AbortController();
    abortCtlRef.current = controller;
    let isDesktopExe = false;
    try {
      // 先确保本地礼物目录已加载（给 GiftScreenshotPanel、giftSummary 图标读取用）
      try {
        const platform = await getPlatform();
        isDesktopExe = platform.isNative && platform.os === "windows";
        await ensureGiftCatalogLoaded(platform);
      } catch {
        // Web 模式下 getPlatform 可能抛错，忽略，走 stats.giftSummary 已带图标即可
      }
      // 首次/尚未有缓存统计时，先快速读取本地缓存立即展示（不拉 B站、无遮罩），
      // 主播页避免空白；随后常规拉取完成后再静默覆盖为最新数据。
      if (!stats) {
        await loadCachedStats();
      }
      // 本函数仅由页面统一刷新触发（冷启动初始化 / 绿色刷新按钮，见 page.tsx finishRefresh）。
      // 必须带 refresh=true：否则会被客户端/服务器当作"打开页面"的本地直出（不拉 B站），
      // 导致冷启动/手动刷新永远拿不到新数据。筛选切换等页面内交互走独立请求，不带此参数。
      const res = await dataFetch(probe ? "/api/anchor/gifts?probe=true" : "/api/anchor/gifts?refresh=true", { cache: "no-store", signal: controller.signal }, (p) => {
        // 进度透传给父级全屏遮罩（首次初始化时遮罩同步显示"获取主播收益"进度）
        onFetchProgress?.(p);
      });
      const data = await res.json();
      if (abortedRef.current || data.message === "cancelled") {
        // 用户主动中止：不改数据、不报错，按非主播处理
        return;
      }
      if (data.message === "needs-relogin") {
        setAuthError("B站登录已失效，请重新扫码登录。");
        // Tauri 静态导出的登录页是 /login.html，必须走 pageUrl 才能正确跳转
        window.location.href = pageUrl("/login");
        return;
      }
      if (data.code === 0 && data.data) {
        setStats(data.data);
        setYesterdayAvailable(data.data.yesterdayAvailable ?? true);
        // 撞到 B站 412 限流：退避重试已在本次运行内就地完成（客户端会按梯度重试同一批请求），
        // 只有"退避用完仍被拦截"才会走到这里，此时不再起跨轮定时器，只提示用户稍后手动刷新续拉。
        if (data.data.quotaExhausted) {
          const tail = data.data.pendingMonths ? `，还剩 ${data.data.pendingMonths} 个月份待补` : "";
          setQuotaHint(`B站 持续限制本机请求频率：已抓 ${data.data.records?.length ?? 0} 条${tail}，退避重试后仍被拦截。稍后点刷新继续补齐，或在「帮助」页的「重建数据」卡片里把重建速度调低。`);
        } else {
          setQuotaHint(null);
        }
        // 无收益判定（仅扫码登录探测会置位）：立即通知父级隐藏"主播"选项卡，
        // 不必等下次账号刷新/重载
        if (data.data.noRevenue) onNoRevenue?.();
        // 盲盒盈亏数据独立存储，与收入统计解耦
        setBlindBoxProfits(data.data.blindBoxProfits);
        setBlindBoxProfitStats(data.data.blindBoxProfitStats);
        // 全站黑白榜（主播榜）自动上传：仅电脑端（exe）保留，数据为官方流水 + 弹幕礼物整合后的口径。
        // 手机 / Web 端不自动上传，避免把不精确的数据覆盖正确数据。
        if (isDesktopExe && mid) {
          void uploadAnchorLeaderboardNow(
            {
              uid: mid,
              name: uname || anchorName || `UID ${mid}`,
              face: anchorFace || undefined,
              preloaded: {
                cards: data.data.blindBoxProfits ?? [],
                stats: data.data.blindBoxProfitStats ?? [],
              },
            },
            { auto: true },
          );
        }
        // 首次加载时保存完整粉丝列表，供筛选下拉框使用
        if (data.data.blindBoxProfits) {
          const anchors: Record<number, Array<{ ruid: number; rname: string; count: number }>> = {};
          for (const bb of data.data.blindBoxProfits) {
            anchors[bb.gift_id] = bb.anchors;
          }
          setFullBlindBoxAnchors(anchors);
        }
      } else if (data.message === "already fetching") {
        // 另一个并发请求正在进行，静默跳过（锁等待模式下基本不会走到此分支）
        console.log("[AnchorGifts] another fetch in progress, skipping this call");
      } else {
        restoreProbeFlag();
        // 本轮未成功（网络等失败）：清掉"将于 HH:MM 自动继续"提示，避免定时器已被取消却仍显示等待
        setQuotaHint(null);
        setAuthError(data.message || "获取数据失败");
      }
    } catch (error) {
      if (abortedRef.current) return;
      restoreProbeFlag();
      setQuotaHint(null);
      console.error("Failed to fetch anchor data:", error);
      setAuthError("网络请求失败，请检查网络连接后重试。");
    } finally {
      abortCtlRef.current = null;
      fetchingRef.current = false;
      setLoading(false);
    }
  }

  async function openFanBubbleChart() {
    if (!stats) return;
    const fans = stats.fanDistribution;
    if (fans.length === 0) return;

    // 按送礼金额排序，只取 top 300 用于显示和头像获取
    const sortedFans = [...fans].sort((a, b) => b.hamster - a.hamster);
    const topFans = sortedFans.slice(0, 300);

    // 立即打开模态框，显示加载状态
    const initialItems: BubbleItem[] = topFans.map(f => ({
      id: f.uid,
      name: f.uname,
      value: Math.round(f.hamster / 100),
      face: fanFaces[f.uid] || "",
    }));
    setFanBubbleData({ items: initialItems, title: "送礼粉丝分布", loading: true, loadingText: "正在获取粉丝头像...<br /> 首次加载较慢，请耐心等待" });

    // 找出还没有头像的uid（只针对top300）
    const missingUids = topFans.filter(f => !fanFaces[f.uid]).map(f => f.uid);
    let faces = { ...fanFaces };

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
            const res = await dataFetch(`/api/tools/user-info?uids=${batch.join(",")}&mid=${mid}&uname=${encodeURIComponent(uname)}`, { cache: "no-store" });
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
        console.log("[FanBubble] 头像获取完成: 成功=" + successCount, "失败=" + failCount, "总计=" + missingUids.length);
        setFanFaces(faces);
      } catch (err) {
        console.error("获取粉丝头像失败:", err);
      }
    }

    const items: BubbleItem[] = topFans.map(f => ({
      id: f.uid,
      name: f.uname,
      value: Math.round(f.hamster / 100),
      face: faces[f.uid] || "",
    }));

    setFanBubbleData({ items, title: "送礼粉丝分布", loading: false });
  }

  // 打开粉丝城堡清单：先立即打开，再对缺头像的粉丝按 uid 批量补头像（复用 /api/tools/user-info 机制），
  // 成功后原地更新模态框数据并缓存到 fanFaces 供其它模块复用；失败静默忽略，保留首字圆标兜底。
  const openCastleModal = (boxName: string, fansArg: Array<{ uid: number; uname: string; face: string; count: number; records: string[] }>) => {
    const normalized = fansArg.map((f) => ({ ...f, uid: Number(f.uid) }));
    setCastleModal({ name: boxName, fans: normalized });
    const missing = normalized.filter((f) => !f.face && !fanFaces[f.uid]).map((f) => f.uid);
    if (missing.length === 0) return;
    const batchSize = 50;
    const batches: number[][] = [];
    for (let i = 0; i < missing.length; i += batchSize) batches.push(missing.slice(i, i + batchSize));
    batches.forEach((batch) => {
      (async () => {
        try {
          const res = await dataFetch(`/api/tools/user-info?uids=${batch.join(",")}&mid=${mid}&uname=${encodeURIComponent(uname)}`, { cache: "no-store" });
          const data = await res.json();
          const map: Record<number, string> = {};
          if (data.code === 0 && data.data) {
            for (const [uidStr, info] of Object.entries(data.data)) {
              const face = (info as any).face || "";
              if (face) map[Number(uidStr)] = face;
            }
          }
          if (Object.keys(map).length > 0) {
            setCastleModal((prev) => prev && { name: prev.name, fans: prev.fans.map((f) => map[f.uid] ? { ...f, face: map[f.uid] } : f) });
            setFanFaces((prev) => ({ ...prev, ...map }));
          }
        } catch {
          // 头像获取失败静默忽略，展示首字圆标
        }
      })();
    });
  };

  const filteredRecords = stats ? (selectedFan
    ? stats.records.filter((r) => r.uid === Number(selectedFan))
    : stats.records) : [];

  const monthlyData = stats ? (() => {
    const map = new Map<string, { hamster: number; count: number }>();
    for (const r of filteredRecords) {
      const d = new Date(r.time);
      const key = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
      const existing = map.get(key) || { hamster: 0, count: 0 };
      existing.hamster += r.hamster;
      existing.count += 1;
      map.set(key, existing);
    }
    if (map.size === 0) return [] as Array<{ month: string; hamster: number; count: number; empty: boolean }>;
    // 横轴范围 = 首个有数据月份 → 当前月份；其间的无数据月份补成空柱（红色）显示，
    // 首个有数据月份之前的空月不显示（不是"最开始最久远的无数据月份"）。
    const startKey = Array.from(map.keys()).sort()[0];
    const now = new Date();
    const endKey = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
    const out: Array<{ month: string; hamster: number; count: number; empty: boolean }> = [];
    let y = Number(startKey.slice(0, 4));
    let m = Number(startKey.slice(4, 6));
    const endY = Number(endKey.slice(0, 4));
    const endM = Number(endKey.slice(4, 6));
    while (y < endY || (y === endY && m <= endM)) {
      const key = `${y}${String(m).padStart(2, "0")}`;
      const v = map.get(key);
      out.push(
        v
          ? { month: key, hamster: v.hamster, count: v.count, empty: false }
          : { month: key, hamster: 0, count: 0, empty: true },
      );
      if (++m > 12) {
        m = 1;
        y += 1;
      }
    }
    return out;
  })() : [];

  const monthRecords = selectedMonth && stats
    ? filteredRecords.filter((r) => {
        const d = new Date(r.time);
        const m = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
        return m === selectedMonth;
      })
    : [];

  const dayRecords = selectedDay !== null
    ? monthRecords.filter((r) => {
        const d = new Date(r.time);
        return d.getDate() === selectedDay;
      })
    : [];

  const dailyData: Map<number, number> = (() => {
    const map = new Map<number, number>();
    for (const r of monthRecords) {
      const d = new Date(r.time);
      const day = d.getDate();
      map.set(day, (map.get(day) ?? 0) + r.hamster);
    }
    return map;
  })();

  const maxDayHamster = dailyData.size > 0 ? Math.max(...dailyData.values()) : 1;

  const calendarData = selectedMonth ? (() => {
    const year = parseInt(selectedMonth.slice(0, 4));
    const month = parseInt(selectedMonth.slice(4, 6)) - 1;
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startDayOfWeek = firstDay.getDay();
    const daysInMonth = lastDay.getDate();
    const startOffset = startDayOfWeek === 0 ? 6 : startDayOfWeek - 1;
    const weeks: Array<Array<{ day: number | null; hamster: number }>> = [];
    let currentWeek: Array<{ day: number | null; hamster: number }> = [];
    for (let i = 0; i < startOffset; i++) {
      currentWeek.push({ day: null, hamster: 0 });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      currentWeek.push({ day: d, hamster: dailyData.get(d) ?? 0 });
      if (currentWeek.length === 7) {
        weeks.push(currentWeek);
        currentWeek = [];
      }
    }
    if (currentWeek.length > 0) {
      while (currentWeek.length < 7) {
        currentWeek.push({ day: null, hamster: 0 });
      }
      weeks.push(currentWeek);
    }
    return { year, month: month + 1, weeks };
  })() : null;

  const periodFans: Array<{ uid: number; uname: string; hamster: number }> = stats ? (() => {
    let records = stats.records;
    if (selectedMonth) {
      records = records.filter((r) => {
        const d = new Date(r.time);
        const m = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`;
        return m === selectedMonth;
      });
    }
    if (selectedDay !== null) {
      records = records.filter((r) => {
        const d = new Date(r.time);
        return d.getDate() === selectedDay;
      });
    }
    const map = new Map<number, { uname: string; hamster: number }>();
    for (const r of records) {
      const existing = map.get(r.uid) ?? { uname: r.uname, hamster: 0 };
      existing.hamster += r.hamster;
      map.set(r.uid, existing);
    }
    return Array.from(map.entries())
      .map(([uid, v]) => ({ uid, uname: v.uname, hamster: v.hamster }))
      .sort((a, b) => b.hamster - a.hamster);
  })() : [];

  // 礼物搜索候选：全部时间全部粉丝的收到礼物名（按数量降序），图标用 giftSummary 目录 + 本地名称回退
  const giftSearchCandidates = stats ? (() => {
    const imgMap = new Map(stats.giftSummary.map(g => [g.gift_id, g.img]));
    const map = new Map<string, { name: string; img: string; count: number }>();
    for (const r of stats.records) {
      const existing = map.get(r.name);
      if (existing) {
        existing.count += r.num;
      } else {
        map.set(r.name, { name: r.name, img: imgMap.get(r.gift_id) || getGiftImgByName(r.name) || "", count: r.num });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  })() : [] as Array<{ name: string; img: string; count: number }>;

  const giftSummaryFiltered = (() => {
    if (!stats) return [];
    // 选中礼物后按名称过滤全部记录（全时间全粉丝，忽略粉丝/月份/日期筛选）
    const rawRecords = giftSearchName
      ? stats.records.filter((r) => r.name === giftSearchName)
      : selectedDay !== null ? dayRecords : (selectedMonth ? monthRecords : filteredRecords);
    // stats.giftSummary 中的 img 已从本地 gift-list.json 获取（getGiftImg()），直接作为主数据源；
    // 旧 ID 记录在汇总中查不到图标时按名称回退本地目录
    const imgMap = new Map(stats.giftSummary.map(g => [g.gift_id, g.img]));
    return buildGiftSummary(rawRecords, (giftId, name) => imgMap.get(giftId) || getGiftImgByName(name));
  })();

  const allFans = stats?.fanDistribution ?? [];

  // 礼物清单对应的日期范围字符串（基于实际记录）
  const giftListDateStr = (() => {
    if (!stats) return "";
    const rawRecords = giftSearchName
      ? stats.records.filter((r) => r.name === giftSearchName)
      : selectedDay !== null ? dayRecords : (selectedMonth ? monthRecords : filteredRecords);
    if (rawRecords.length === 0) return "";
    const dates = rawRecords.map(r => r.time.slice(0, 10));
    const min = dates.reduce((a, b) => a < b ? a : b);
    const max = dates.reduce((a, b) => a > b ? a : b);
    const fmt = (d: string) => d.replace(/-/g, ".");
    return min === max ? fmt(min) : `${fmt(min)}-${fmt(max)}`;
  })();

  // 礼物清单对应的粉丝名（搜索选中礼物时显示礼物名，弹窗标题随之变化）
  const giftListFanName = giftSearchName
    ? giftSearchName
    : selectedFan
      ? (allFans.find((f) => f.uid === Number(selectedFan))?.uname ?? "")
      : "";

  const pieColors = ["#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#c026d3", "#f59e0b", "#10b981", "#6366f1", "#ec4899", "#14b8a6", "#f97316", "#8b5cf6", "#e11d48", "#0284c7", "#b91c1c", "#047857", "#b45309", "#6d28d9"];

  /** 上报一次素材下载：本地乐观 +1，服务器返回累计值后校正（与 /sucai 公开页共享同一份计数） */
  function reportMaterialDownload(url: string) {
    if (!url) return;
    setMaterialClicks((c) => ({ ...c, [url]: (c[url] ?? 0) + 1 }));
    fetch(serverApiUrl("/api/materials/click"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    })
      .then((r) => r.json())
      .then((json) => {
        const n = json?.data?.count;
        if (typeof n === "number") setMaterialClicks((c) => ({ ...c, [url]: n }));
      })
      .catch(() => {});
  }

  /**
   * 下载活动素材：远程链接先经服务器图片代理取回为 dataURL（规避跨域/Referer 限制），
   * 再按平台落盘——Windows 桌面端统一写入软件所在目录的「B瓜保存资源」文件夹，
   * 移动端存入系统相册，Web 直接下载。
   */
  async function downloadMaterial(index: number, mat: { name: string; url: string }) {
    if (downloadingMaterial !== null) return;
    setDownloadingMaterial(index);
    try {
      // 本地上传的素材是服务器相对路径，直取即可；远程链接走图片代理规避跨域/Referer 限制
      const fetchUrl = mat.url.startsWith("/")
        ? serverApiUrl(mat.url)
        : serverApiUrl(`/api/proxy/image?url=${encodeURIComponent(mat.url)}`);
      const res = await fetch(fetchUrl);
      if (!res.ok) throw new Error(`素材获取失败(${res.status})`);
      const blob = await res.blob();
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(typeof fr.result === "string" ? fr.result : "");
        fr.onerror = () => reject(new Error("素材读取失败"));
        fr.readAsDataURL(blob);
      });
      // 文件名沿用链接扩展名（gif/png/jpg/webp/avif/bmp），无扩展名时按 gif
      const ext = (mat.url.match(/\.(gif|png|jpe?g|webp|avif|bmp)(?:$|[?&#])/i)?.[1] || "gif").toLowerCase();
      const safeName = (mat.name || "素材").replace(/[\\/:*?"<>|]/g, "_");
      const fileName = `${safeName}.${ext}`;
      let saveRes: "ok" | "fallback" = "ok";
      if (await usesOutputFolder()) {
        // Windows 桌面端：统一落盘到软件所在目录的「B瓜保存资源」文件夹
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const dst = await saveToMaterialFolder(bytes, fileName);
        showToast?.(`素材已保存到 ${dst}`);
      } else {
        saveRes = await saveMobileOrDownload(dataUrl, fileName);
      }
      if (saveRes === "fallback") {
        // 移动端插件不可用：弹出预览供长按保存
        setMaterialPreview({ url: dataUrl, name: mat.name || "素材" });
      }
      reportMaterialDownload(mat.url);
    } catch (err) {
      console.error("[downloadMaterial] 下载失败:", err);
      showToast?.("素材下载失败，请稍后重试");
    } finally {
      setDownloadingMaterial(null);
    }
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Auth error banner */}
      {authError && (
        <div className="content-wrapper px-2 py-2 bg-amber-50 rounded-lg">
          <p className="text-sm text-amber-800">{authError}</p>
        </div>
      )}

      {/* B站 412 限流提示（退避重试后仍被拦截、提前收尾时展示，说明剩余待补月份） */}
      {quotaHint && (
        <div className="content-wrapper px-2 py-2 bg-amber-50 rounded-lg">
          <p className="text-sm text-amber-800">{quotaHint}</p>
        </div>
      )}

      {/* 首次/重建的加载进度统一由页面级全屏遮罩（DataInitOverlay）展示，
          这里不再维护模块内的第二套加载遮罩 */}

      {/* Content - 与粉丝页一致：不做内部滚动，交给页面根滚动，
          使顶部按钮组 sticky 能贴住视口顶部 */}
      {stats && (
        <div className="flex-1 py-3">
          <div className="content-wrapper px-2 min-w-0">
            {/* 服务器账号顶部提示：本机无登录凭证，仅可查看；刷新从服务器重载（与主页同一位置/样式） */}
            {isServerAccount && (
              <div className="mb-2 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-xs leading-relaxed">
                服务器账号，无登录凭证，仅可查看，刷新重载
              </div>
            )}
            {/* Tab bar - segmented control, sticky at top, 整体居中
                顶部不额外留白（pb-2）：与「帮助」页统一，首个内容距离安全区 12px。 */}
            <div className="flex items-center justify-center gap-2.5 px-4 pb-2 mb-2 sticky top-0 nav-sticky bg-[#f5f5f5]/95 backdrop-blur z-10">
              {/* 分段按钮组（宽度覆盖页面 80%，更扁；按钮均分） */}
              <div className="flex items-center rounded-full border border-black/10 bg-white/85 p-1 shadow-sm shrink-0 w-[80%] max-w-[800px]">
                {(["revenue", "blindbox", "display", "gift_screenshot", "other"] as const)
                  .filter((tab) => tab !== "display" || displaySupported) // 展示仅 Windows 桌面显示
                  .map((tab) => (
                  <button
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`flex-1 rounded-full px-2 py-1 text-sm font-medium transition-all ${
                      activeTab === tab
                        ? "bg-[#1f1c17] text-white shadow-sm"
                        : "text-black/65 hover:bg-black/5"
                    }`}
                  >
                    {tab === "revenue" ? "收入" : tab === "blindbox" ? "盲盒" : tab === "display" ? "展示" : tab === "gift_screenshot" ? "大礼物" : "其他"}
                  </button>
                ))}
              </div>
              {/* 刷新按钮（右侧）：缺口弧形边框，按钮状态/行为与粉丝页完全一致
                  - syncing=true → 三点动画（全局同步信号，粉丝/主播同时出现）
                  - lastRefreshTime 存在 → 显示时间（父组件统一维护，粉丝/主播同值）
                  - 否则 → "刷新" 字样
                  - 非本机账号 + 非服务器账号 → 禁用并半透明（和粉丝页对称） */}
              <div className="shrink-0">
                <button
                  onClick={() => {
                    if (isServerAccount) {
                      onRefresh?.();
                      return;
                    }
                    if (!isLocalAccount) {
                      showToast?.("非本机登录账号，没有登录凭证，无法更新数据");
                      return;
                    }
                    onRefresh?.();
                  }}
                  disabled={syncing || loading || (!isLocalAccount && !isServerAccount)}
                  className={`refresh-btn-arc relative flex items-center justify-center h-[34px] w-[34px] ${!isLocalAccount && !isServerAccount ? "opacity-40" : ""}`}
                >
                  {syncing ? (
                    <span className="relative z-10 flex items-center gap-[2px] text-[#22c55e] select-none">
                      <span className="dot-anim w-[3px] h-[3px] rounded-full bg-current" style={{ animationDelay: "0ms" }} />
                      <span className="dot-anim w-[3px] h-[3px] rounded-full bg-current" style={{ animationDelay: "150ms" }} />
                      <span className="dot-anim w-[3px] h-[3px] rounded-full bg-current" style={{ animationDelay: "300ms" }} />
                    </span>
                  ) : lastRefreshTime ? (
                    <span className="relative z-10 text-[10px] leading-none font-medium text-[#22c55e] select-none">{lastRefreshTime}</span>
                  ) : (
                    <span className="relative z-10 text-[10px] leading-none font-medium text-[#22c55e] select-none">刷新</span>
                  )}
                </button>
              </div>
            </div>

            <section className="grid grid-cols-1 gap-6 w-full min-w-0">
              {/* 收入统计 tab */}
              {activeTab === "revenue" && (
                <article className="rounded-xl border border-black/10 bg-white/80 p-3 shadow-[0_20px_80px_rgba(31,28,23,0.08)] overflow-visible">
                  {stats.dateRange && (
                    <div className="text-xs text-black/40 mb-3 flex items-center gap-1">
                      统计范围: {stats.dateRange.start.replace(/-/g, ".")} - {stats.dateRange.end.replace(/-/g, ".")}
                      <InfoHint text="最长只有最近3年记录" />
                    </div>
                  )}

                  <div className="grid gap-3 grid-cols-2 sm:grid-cols-4 mb-3">
                    <div className="rounded-lg border border-black/10 bg-[#eef3fb] p-3">
                      <div className="text-xs text-black/45">总收益（已扣除一半）</div>
                      <div className="mt-1 text-xl font-semibold">{formatBattery(stats.totalHamster)} <span className="text-xs font-normal text-black/45">电池</span></div>
                    </div>
                    <div className="rounded-lg border border-black/10 bg-[#fff7ef] p-3">
                      <div className="text-xs text-black/45">收礼次数</div>
                      <div className="mt-1 text-xl font-semibold">{stats.totalCount}</div>
                    </div>
                    <div className="rounded-lg border border-black/10 bg-[#f0f7ee] p-3">
                      <div className="text-xs text-black/45">礼物种类</div>
                      <div className="mt-1 text-xl font-semibold">{stats.giftTypes}</div>
                    </div>
                    <div
                      className="rounded-lg border border-black/10 bg-[#f5f0f7] p-3 cursor-pointer hover:shadow-md transition-shadow"
                      onClick={openFanBubbleChart}
                    >
                      <div className="text-xs text-black/45">
                        送礼粉丝（点击看图）
                      </div>
                      <div className="mt-1 text-xl font-semibold">{stats.fanCount}</div>
                    </div>
                  </div>

                  {/* 最新记录（默认折叠，只显示最新 1 条；最多展示最近 10 条） */}
                  {stats.records.length > 0 && (() => {
                    const recent = [...stats.records]
                      .sort((a, b) => String(b.time).localeCompare(String(a.time)))
                      .slice(0, 10);
                    const visible = recentExpanded ? recent : recent.slice(0, 1);
                    return (
                      <div className="rounded-lg border border-black/10 bg-[#f9f4ea] p-3 mb-3">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-sm font-medium text-black/65">最新记录（只能到昨日）</span>
                          {recent.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setRecentExpanded((v) => !v)}
                              aria-expanded={recentExpanded}
                              aria-label={recentExpanded ? "收起记录" : "展开最近10条记录"}
                              title={recentExpanded ? "收起" : "展开最近10条"}
                              className="flex h-6 w-6 items-center justify-center rounded-full border border-black/10 bg-white/70 text-black/55 transition hover:border-black/25 hover:text-black/80 active:scale-95"
                            >
                              <svg
                                className={`h-3.5 w-3.5 transition-transform ${recentExpanded ? "rotate-180" : ""}`}
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth={2}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="m6 9 6 6 6-6" />
                              </svg>
                            </button>
                          )}
                        </div>
                        <div className="space-y-2">
                          {visible.map((record, idx) => (
                            <div key={`${record.time}-${record.uid}-${record.gift_id}-${idx}`} className="flex items-center justify-between text-sm">
                              <span className="font-medium">{record.name}×{record.num}</span>
                              <span className="text-black">{record.uname}</span>
                              <span className="text-black/55">{record.time.replace(/^\d{4}-/, "")}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  <hr className="border-t border-black/10 my-2" />

                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-0">
                    <div className="min-w-0 pr-2 border-r border-black/10">
                      <h3 className="text-sm font-semibold tracking-tight text-center mb-1">日期统计</h3>
                      {monthlyData.length > 0 && (() => {
                        const barWidth = 10;
                        const shouldSkipLabels = monthlyData.length > 8;
                        // 月度柱自定义形状：空数据月画统一高度的红柱（红边框 + 半透明红填充，选中后填充更红），
                        // 有数据月默认灰色、选中月黑色。
                        // 每根柱附一个与 hover 高亮列完全一致的透明热区（完整 category band 宽 × 绘图区全高），
                        // 仅扩大点击命中范围（矮柱也能整列点中），视觉显示仍由下方柱体本身决定。
                        const EMPTY_BAR_H = 34;
                        const EMPTY_FILL = "rgba(239,68,68,0.16)";
                        const EMPTY_FILL_ACTIVE = "rgba(239,68,68,0.45)";
                        const renderMonthBar = (p: any) => {
                          const x = Number(p.x ?? 0);
                          const y = Number(p.y ?? 0);
                          const w = Number(p.width ?? 0);
                          const h = Number(p.height ?? 0);
                          const bottom = y + h; // value=0 → h=0 → bottom 即零轴
                          const vb = p.parentViewBox;
                          // 热区宽度 = hover cursor 的 band 宽（绘图区宽 / 月份总数），以柱中心对齐
                          const count = monthlyData.length;
                          const bandW = vb && typeof vb.width === "number" && count > 0 ? vb.width / count : w;
                          const bandX = x + w / 2 - bandW / 2;
                          const plotTop = vb && typeof vb.y === "number" ? vb.y : y;
                          const plotH = vb && typeof vb.height === "number" ? vb.height : Math.max(bottom - plotTop, 0);
                          const selected = p.payload?.month === selectedMonth;
                          let visual;
                          if (p.payload?.empty) {
                            visual = (
                              <rect x={x} y={bottom - EMPTY_BAR_H} width={w} height={EMPTY_BAR_H} rx={3} ry={3}
                                fill={selected ? EMPTY_FILL_ACTIVE : EMPTY_FILL} stroke="#ef4444" strokeWidth={1} />
                            );
                          } else if (h) {
                            visual = <rect x={x} y={y} width={w} height={h} rx={3} ry={3} fill={selected ? "#1f1c17" : "#9ca3af"} />;
                          } else {
                            visual = <rect x={x} y={y} width={w} height={0} />;
                          }
                          return (
                            <g>
                              <rect x={bandX} y={plotTop} width={bandW} height={plotH} fill="rgba(0,0,0,0)" />
                              {visual}
                            </g>
                          );
                        };

                        function formatHamsterForTooltip(value: number) {
                          const battery = value / 100;
                          if (battery >= 10000) return `${(battery / 10000).toFixed(1)}万 电池`;
                          return `${battery % 1 === 0 ? battery : battery.toFixed(1)} 电池`;
                        }

                        // 同一张月度图：内联小图 / 全屏模态框大图共用（仅高度与柱宽不同）
                        const renderMonthlyChart = (height: number, chartBarWidth: number) => {
                          const minWidth = Math.max(monthlyData.length * (chartBarWidth + 6) + 20, 100);
                          return (
                            <div className="overflow-x-auto" style={{ scrollbarWidth: "thin" }}>
                              <div style={{ width: "100%", minWidth: `${minWidth}px` }}>
                                <ResponsiveContainer width="100%" height={height} minWidth={0}>
                                  <BarChart data={monthlyData} margin={{ top: 16, right: 2, left: 2, bottom: 2 }}>
                                    <XAxis dataKey="month" tickFormatter={monthLabel} tick={{ fontSize: 10, fill: "#888" }} axisLine={{ stroke: "#e5e0d8" }} tickLine={false} />
                                    <Tooltip
                                      content={({ active, label, payload }: any) => {
                                        if (!(active && payload && payload.length)) return null;
                                        const entry = monthlyData.find((e) => e.month === String(label));
                                        return (
                                          <div style={{ borderRadius: "12px", border: "1px solid #e5e0d8", background: "#fff", padding: "8px 12px", fontSize: "12px" }}>
                                            <p style={{ margin: 0, fontWeight: 500 }}>{monthLabel(String(label))}</p>
                                            {entry?.empty ? (
                                              <p style={{ margin: "4px 0 0 0", color: "#ef4444" }}>无数据</p>
                                            ) : (
                                              <p style={{ margin: "4px 0 0 0", color: "#1f1c17" }}>{formatHamsterForTooltip(Number(payload[0].value))}</p>
                                            )}
                                          </div>
                                        );
                                      }}
                                    />
                                    <Bar dataKey="hamster" barSize={chartBarWidth} isAnimationActive={false}
                                      shape={renderMonthBar}
                                      onClick={(data: any) => { if (data?.month) { setSelectedMonth(data.month === selectedMonth ? null : data.month); setSelectedDay(null); } }}
                                      label={(props: any) => {
                                        const { x, y, width, value, index } = props;
                                        if (!value) return null;
                                        if (shouldSkipLabels && index % 3 !== 0) return null;
                                        const rmb = value / 100;
                                        const text = rmb >= 10000 ? `${(rmb / 10000).toFixed(1)}万` : (rmb % 1 === 0 ? rmb : rmb.toFixed(1));
                                        return <text x={x + width / 2} y={y - 4} textAnchor="middle" fontSize={9} fill="#888">{text}</text>;
                                      }}
                                    />
                                  </BarChart>
                                </ResponsiveContainer>
                              </div>
                            </div>
                          );
                        };

                        return (
                          <div className="outline-none [&_*]:outline-none [&_*]:focus:outline-none">
                            <div className="flex items-start justify-between">
                              <div className="text-[10px] text-black/45">月度统计</div>
                              <button
                                onClick={() => setMonthlyChartFullscreen(true)}
                                title="全屏查看"
                                className="flex h-6 w-6 items-center justify-center rounded-md border border-black/10 text-black/40 transition hover:border-black/25 hover:bg-black/5 hover:text-black/70"
                              >
                                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                                  <path d="M6 2H2v4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
                                </svg>
                              </button>
                            </div>
                            {renderMonthlyChart(170, barWidth)}
                            <ChartFullscreenModal open={monthlyChartFullscreen} onClose={() => setMonthlyChartFullscreen(false)} title="月度统计"
                              render={(h: number) => renderMonthlyChart(h, barWidth)}
                            />
                          </div>
                        );
                      })()}

                      {selectedMonth && calendarData && (
                        <div className="mt-2 border-t border-black/10 pt-2">
                          <div className="text-xs font-medium text-black/70 mb-1">
                            {calendarData.year}年{calendarData.month}月
                          </div>
                          <div className="grid grid-cols-7 mb-0.5">
                            {["一", "二", "三", "四", "五", "六", "日"].map((d) => (
                              <div key={d} className="text-center text-[9px] text-black/35 py-0.5">{d}</div>
                            ))}
                          </div>
                          {calendarData.weeks.map((week, wi) => (
                            <div key={wi} className="grid grid-cols-7 gap-0.5">
                              {week.map((cell, ci) => {
                                const intensity = cell.day !== null && cell.hamster > 0
                                  ? Math.min(cell.hamster / maxDayHamster, 1)
                                  : 0;
                                const isSelected = cell.day === selectedDay;
                                return (
                                  <button
                                    key={ci}
                                    disabled={cell.day === null}
                                    onClick={() => {
                                      if (cell.day !== null) setSelectedDay(cell.day === selectedDay ? null : cell.day);
                                    }}
                                    className={`flex flex-col items-center justify-center rounded text-[10px] py-0.5 transition ${
                                      cell.day === null ? "" : isSelected ? "bg-[#2563eb] text-white font-semibold" : ""
                                    }`}
                                    style={
                                      cell.day !== null && !isSelected
                                        ? { backgroundColor: intensity > 0 ? `rgba(31,28,23,${0.08 + intensity * 0.25})` : undefined, color: intensity > 0.6 ? "white" : undefined }
                                        : undefined
                                    }
                                    title={cell.day !== null ? `${cell.day}日: ${formatBattery(cell.hamster)}电池` : ""}
                                  >
                                    {cell.day !== null && (
                                      <>
                                        <span>{cell.day}</span>
                                        {cell.hamster > 0 && (
                                          <span className="text-[8px] opacity-70 leading-none">{formatCoinsShort(cell.hamster / 100)}</span>
                                        )}
                                      </>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="pl-2">
                      <h3 className="text-sm font-semibold tracking-tight text-center mb-1">粉丝分布</h3>
                      <div className="flex flex-col">
                        {allFans.length > 0 && (() => {
                          const TOP_N = 20;
                          const buildPieData = (fans: Array<{ uid: number; uname: string; hamster: number }>) => {
                            const result: Array<{ uname: string; hamster: number; uid: number | null; fill: string; battery: number }> = [];
                            let otherHamster = 0;
                            for (let i = 0; i < fans.length; i++) {
                              if (i < TOP_N) {
                                result.push({ uname: fans[i].uname, hamster: fans[i].hamster, uid: fans[i].uid, fill: pieColors[i % pieColors.length], battery: fans[i].hamster / 100 });
                              } else {
                                otherHamster += fans[i].hamster;
                              }
                            }
                            if (otherHamster > 0) {
                              result.push({ uname: "其他", hamster: otherHamster, uid: null, fill: "#94a3b8", battery: otherHamster / 100 });
                            }
                            return result;
                          };
                          const allTimePieData = buildPieData(allFans);
                          return (
                            <>
                              <div className="text-[10px] text-black/45">全部时期</div>
                              <div className="outline-none [&_*]:outline-none [&_*]:focus:outline-none -mx-1" style={{ height: 170 }}>
                                <ResponsiveContainer width="100%" height={170}>
                                  <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                                    <Pie
                                      data={allTimePieData}
                                      dataKey="hamster"
                                      nameKey="uname"
                                      cx="50%"
                                      cy="50%"
                                      outerRadius="95%"
                                      paddingAngle={0}
                                      isAnimationActive={false}
                                      onClick={(data: any, index: number, e: any) => {
                                        if (data?.uid !== null && data?.uid !== undefined) {
                                          const uidStr = String(data.uid);
                                          setSelectedFan(uidStr === selectedFan ? "" : uidStr);
                                          setSelectedDay(null);
                                        }
                                        // 点击扇形：选中/取消选中。移动端只有选中才显示提示框
                                        setPieActive(pieActive?.chart === "all" && pieActive?.index === index ? null : { chart: "all", index });
                                        if (typeof (e as any)?.clientX === "number") {
                                          setPieTipPos({ x: (e as any).clientX, y: (e as any).clientY });
                                        }
                                      }}
                                      cursor="pointer"
                                    >
                                      {allTimePieData.map((entry, index) => (
                                        <Cell
                                          key={`cell-all-${index}`}
                                          fill={entry.fill}
                                          stroke={selectedFan && entry.uid !== null && String(entry.uid) === selectedFan ? "#1f1c17" : "none"}
                                          strokeWidth={selectedFan && entry.uid !== null && String(entry.uid) === selectedFan ? 2 : 0}
                                        />
                                      ))}
                                    </Pie>
                                    {/* 桌面端用 hover 显示提示框 */}
                                    {!pieIsMobile && (
                                      <Tooltip content={<PieTooltip />} />
                                    )}
                                    {/* 移动端：仅选中时显示提示框 */}
                                    {pieIsMobile && pieActive?.chart === "all" && allTimePieData[pieActive.index] && (
                                      <PieTooltip
                                        active
                                        coordinate={pieTipPos}
                                        payload={[{
                                          name: allTimePieData[pieActive.index].uname,
                                          value: allTimePieData[pieActive.index].hamster,
                                          payload: { fill: allTimePieData[pieActive.index].fill, battery: allTimePieData[pieActive.index].battery },
                                        }]}
                                      />
                                    )}
                                  </PieChart>
                                </ResponsiveContainer>
                              </div>
                            </>
                          );
                        })()}

                        {selectedMonth && periodFans.length > 0 && (() => {
                          const TOP_N = 20;
                          const buildPieData = (fans: Array<{ uid: number; uname: string; hamster: number }>) => {
                            const result: Array<{ uname: string; hamster: number; uid: number | null; fill: string; battery: number }> = [];
                            let otherHamster = 0;
                            for (let i = 0; i < fans.length; i++) {
                              if (i < TOP_N) {
                                result.push({ uname: fans[i].uname, hamster: fans[i].hamster, uid: fans[i].uid, fill: pieColors[i % pieColors.length], battery: fans[i].hamster / 100 });
                              } else {
                                otherHamster += fans[i].hamster;
                              }
                            }
                            if (otherHamster > 0) {
                              result.push({ uname: "其他", hamster: otherHamster, uid: null, fill: "#94a3b8", battery: otherHamster / 100 });
                            }
                            return result;
                          };
                          const periodPieData = buildPieData(periodFans);
                          const title = selectedDay !== null
                            ? `${selectedMonth.slice(0, 4)}年${parseInt(selectedMonth.slice(4, 6))}月${selectedDay}日粉丝分布`
                            : `${selectedMonth.slice(0, 4)}年${parseInt(selectedMonth.slice(4, 6))}月粉丝分布`;
                          return (
                            <div className="mt-2 border-t border-black/10 pt-2">
                              <div className="text-[10px] text-black/45">{title}</div>
                              <div className="outline-none [&_*]:outline-none [&_*]:focus:outline-none -mx-1" style={{ height: 170 }}>
                                <ResponsiveContainer width="100%" height={170}>
                                  <PieChart margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                                    <Pie
                                      data={periodPieData}
                                      dataKey="hamster"
                                      nameKey="uname"
                                      cx="50%"
                                      cy="50%"
                                      outerRadius="95%"
                                      paddingAngle={0}
                                      isAnimationActive={false}
                                      onClick={(data: any, index: number, e: any) => {
                                        if (data?.uid !== null && data?.uid !== undefined) {
                                          const uidStr = String(data.uid);
                                          setSelectedFan(uidStr === selectedFan ? "" : uidStr);
                                          setSelectedDay(null);
                                        }
                                        // 点击扇形：选中/取消选中。移动端只有选中才显示提示框
                                        setPieActive(pieActive?.chart === "period" && pieActive?.index === index ? null : { chart: "period", index });
                                        if (typeof (e as any)?.clientX === "number") {
                                          setPieTipPos({ x: (e as any).clientX, y: (e as any).clientY });
                                        }
                                      }}
                                      cursor="pointer"
                                    >
                                      {periodPieData.map((entry, index) => (
                                        <Cell
                                          key={`cell-period-${index}`}
                                          fill={entry.fill}
                                          stroke={selectedFan && entry.uid !== null && String(entry.uid) === selectedFan ? "#1f1c17" : "none"}
                                          strokeWidth={selectedFan && entry.uid !== null && String(entry.uid) === selectedFan ? 2 : 0}
                                        />
                                      ))}
                                    </Pie>
                                    {/* 桌面端用 hover 显示提示框 */}
                                    {!pieIsMobile && (
                                      <Tooltip content={<PieTooltip />} />
                                    )}
                                    {/* 移动端：仅选中时显示提示框 */}
                                    {pieIsMobile && pieActive?.chart === "period" && periodPieData[pieActive.index] && (
                                      <PieTooltip
                                        active
                                        coordinate={pieTipPos}
                                        payload={[{
                                          name: periodPieData[pieActive.index].uname,
                                          value: periodPieData[pieActive.index].hamster,
                                          payload: { fill: periodPieData[pieActive.index].fill, battery: periodPieData[pieActive.index].battery },
                                        }]}
                                      />
                                    )}
                                  </PieChart>
                                </ResponsiveContainer>
                              </div>
                            </div>
                          );
                        })()}

                        <div className="mt-1">
                          <Dropdown
                            value={selectedFan}
                            onChange={(v) => { setSelectedFan(v); setSelectedDay(null); }}
                            placeholder="全部粉丝（电池）"
                            className="w-full rounded border border-black/10 bg-white px-2 py-1 text-xs text-black/80 outline-none"
                            options={[
                              { value: "", label: "全部粉丝（电池）" },
                              ...(selectedMonth ? periodFans : allFans).map((fan) => ({
                                value: String(fan.uid),
                                label: `${fan.uname} (${formatBattery(fan.hamster)})`,
                              })),
                            ]}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <hr className="border-t border-black/10 my-2" />

                  <div>
                    {/* 礼物搜索：输入过滤收到的礼物名，候选动态下拉，点击选中后清单按礼物显示全部时间全部粉丝 */}
                    <div className="relative mb-2">
                      <div className="flex items-center gap-1.5 rounded-lg border border-black/10 bg-black/[0.03] px-2.5 py-1.5 focus-within:border-black/25 transition-colors">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5 shrink-0 text-black/35">
                          <circle cx="11" cy="11" r="7" />
                          <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                        </svg>
                        <input
                          value={giftSearchName ?? giftSearchText}
                          onChange={(e) => {
                            if (giftSearchName) setGiftSearchName(null);
                            setGiftSearchText(e.target.value);
                            setGiftSearchOpen(true);
                          }}
                          onFocus={() => setGiftSearchOpen(true)}
                          onBlur={() => window.setTimeout(() => setGiftSearchOpen(false), 120)}
                          placeholder="搜索礼物名称（全部时间、全部粉丝）"
                          className="flex-1 bg-transparent text-xs outline-none placeholder:text-black/35"
                        />
                        {giftSearchName && (
                          <button
                            onClick={() => setGiftSearchName(null)}
                            title="清除礼物筛选"
                            className="shrink-0 text-black/40 hover:text-black/70 transition-colors"
                          >
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5" strokeLinecap="round">
                              <path d="M18 6 6 18M6 6l12 12" />
                            </svg>
                          </button>
                        )}
                      </div>
                      {giftSearchOpen && giftSearchText.trim() !== "" && (
                        <div className="absolute left-0 right-0 top-full mt-1 z-50 max-h-56 overflow-y-auto rounded-lg border border-black/10 bg-white shadow-lg">
                          {(() => {
                            const q = giftSearchText.trim();
                            const matches = giftSearchCandidates.filter((c) => c.name.includes(q)).slice(0, 30);
                            return matches.length > 0 ? (
                              matches.map((m) => (
                                <button
                                  key={m.name}
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    setGiftSearchName(m.name);
                                    setGiftSearchText("");
                                    setGiftSearchOpen(false);
                                  }}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-black/5"
                                >
                                  {m.img && <img src={m.img} alt="" className="w-4 h-4 rounded shrink-0" />}
                                  <span className="flex-1 truncate">{m.name}</span>
                                  <span className="shrink-0 text-black/40">{m.count}</span>
                                </button>
                              ))
                            ) : (
                              <div className="px-3 py-2 text-xs text-black/45">无匹配礼物</div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold tracking-tight flex items-center gap-1">
                        礼物清单
                        <span className="ml-2 text-xs font-normal text-black/45">
                          {giftSearchName ? "全部粉丝" : selectedFan ? (allFans.find((f) => f.uid === Number(selectedFan))?.uname ?? "") : "全部粉丝"}
                        </span>
                        <span className="ml-2 text-xs font-normal text-black/45">
                          {giftSearchName
                            ? "全部时间"
                            : selectedMonth
                              ? `${monthLabel(selectedMonth)}${selectedDay !== null ? `.${selectedDay}日` : ""}`
                              : stats.dateRange ? `${stats.dateRange.start.replace(/-/g, ".")} - ${stats.dateRange.end.replace(/-/g, ".")}` : "全部时间"}
                        </span>
                        <span className="ml-2 text-xs font-semibold text-black/65">
                          {formatBattery(giftSummaryFiltered.reduce((s, g) => s + g.hamster, 0))}电池
                        </span>
                      </h3>
                      {giftSummaryFiltered.length > 0 && (
                        <button
                          onClick={() => setShowGiftSaveModal(true)}
                          className="rounded-full bg-[#1f1c17] px-3 py-1 text-xs font-medium text-white transition hover:opacity-90"
                        >
                          保存为图片
                        </button>
                      )}
                    </div>

                    {giftSummaryFiltered.length > 0 ? (
                      <div className="mt-2 overflow-hidden rounded-xl border border-black/10">
                        <table className="w-full border-collapse text-left text-sm">
                          <thead className="bg-black/5 text-black/60">
                            <tr>
                              <th className="px-3 py-1.5 font-medium text-xs">礼物</th>
                              <th className="px-3 py-1.5 font-medium text-xs text-right whitespace-nowrap">单价(电池)</th>
                              <th className="px-3 py-1.5 font-medium text-xs text-right">数量</th>
                              <th className="px-3 py-1.5 font-medium text-xs text-right whitespace-nowrap">小计(电池)</th>
                            </tr>
                          </thead>
                          <tbody>
                            {giftSummaryFiltered.map((gift) => (
                              <tr key={`${gift.gift_id}_${gift.name}`} className="border-t border-black/10 bg-white">
                                <td className="px-3 py-1.5">
                                  <div className="flex items-center gap-1.5">
                                    {gift.img ? <img src={gift.img} alt="" className="w-5 h-5 rounded flex-shrink-0" /> : null}
                                    <span className="font-medium text-xs">{gift.name}</span>
                                  </div>
                                </td>
                                <td className="px-3 py-1.5 text-right text-xs">{formatBattery(gift.hamster / gift.num)}</td>
                                <td className="px-3 py-1.5 text-right text-xs">{gift.num}</td>
                                <td className="px-3 py-1.5 text-right text-xs">{formatBattery(gift.hamster)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="mt-2 text-xs text-black/45">暂无礼物记录</p>
                    )}
                  </div>
                </article>
              )}

              {/* 盲盒盈亏 tab */}
              {activeTab === "blindbox" && (
                <>
                  <LeaderboardLink
                    mode="anchor-blind"
                    upload={
                      displaySupported
                        ? () =>
                            uploadAnchorLeaderboardNow({
                              uid: mid,
                              name: uname || anchorName || `UID ${mid}`,
                              face: anchorFace || undefined,
                            })
                        : undefined
                    }
                    uploadDisabledHint={displaySupported ? undefined : "仅限电脑端"}
                    uploadKey={`anchor:${mid}`}
                  />
                  {blindBoxProfits && blindBoxProfits.length > 0 ? (
                    <div className="space-y-5">
                      {blindBoxProfits.map((bb, idx) => {
                        const theme = themeForAnchorBox(bb.gift_id, idx);
                        const filter = getBlindBoxFilter(bb.gift_id);
                        const blindPrice = bb.blindPrice; // 单位：电池（完整爆出价值，不折半）
                        // 盲盒口径统一为「爆出礼物价值」电池：金仓鼠 / 50（×2/100），不再按收益折半
                        const totalSpent = bb.cost / 50;
                        const totalEarned = bb.totalHamster / 50;
                        const profit = bb.profit / 50;
                        return (
                          <div key={bb.gift_id} className="rounded-xl border border-gray-200 bg-white shadow-sm">
                            {/* Row 1: 盲盒图标+名称 + 统计时间 */}
                            <div className={`flex items-center gap-2 rounded-t-xl border-b px-2 py-2 ${theme.header}`}>
                              {(bb.img || BLIND_BOX_CONFIG.icons[bb.gift_id]) && (
                                <img src={bb.img || BLIND_BOX_CONFIG.icons[bb.gift_id]} alt="" className="w-6 h-6 rounded" />
                              )}
                              <span className="min-w-0 truncate font-semibold text-sm">{bb.name}</span>
                              {(refreshingBoxId === bb.gift_id || loading) && (
                                <span
                                  aria-label="刷新中"
                                  className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-black/15 border-t-black/60"
                                />
                              )}
                              <span className="ml-auto shrink-0 text-xs opacity-70 inline-flex items-center gap-1">
                                {bb.dateRange
                                  ? `${bb.dateRange.start.replace(/-/g, ".")} - ${bb.dateRange.end.replace(/-/g, ".")}`
                                  : "无数据"}
                                {idx === 0 && <InfoHint align="right" text="最长只有最近3年记录，今日数据例外，官方更新有一天延迟，所以只在本软件打开期间才能记录" />}
                              </span>
                            </div>

                            <div className="p-2">
                            {/* Row 2: 时间筛选 + 粉丝筛选 */}
                            <div className="grid grid-cols-2 gap-2 mb-2">
                              <div className="flex overflow-hidden rounded-lg border border-gray-200">
                                {(["all", "thisMonth", "thisWeek", "today"] as const).map((key) => {
                                    const disabled = key === "today" && !displaySupported;
                                    return (
                                    <button
                                      key={key}
                                      aria-disabled={disabled}
                                      title={disabled ? todayDisabledHint : undefined}
                                      onClick={() => {
                                        if (disabled) {
                                          showGlobalToast(todayDisabledHint);
                                          return;
                                        }
                                        const next = { ...filter, dateRange: key };
                                        setBlindBoxFilters((prev) => ({ ...prev, [bb.gift_id]: next }));
                                        const dateParam = key !== "all" ? `dateRange=${key}` : "";
                                        const fanParam = next.fan ? `fan=${next.fan}` : "";
                                        const params = [dateParam, fanParam].filter(Boolean).join("&");
                                        void refreshBlindBox(bb.gift_id, `/api/anchor/gifts${params ? `?${params}` : ""}`);
                                      }}
                                      className={`flex-1 px-1 py-1 text-[10px] whitespace-nowrap transition ${
                                        filter.dateRange === key
                                          ? theme.accent
                                          : disabled
                                            ? "bg-gray-100 text-gray-400 cursor-not-allowed"
                                            : "bg-white text-gray-600 hover:bg-gray-50"
                                      }`}
                                    >
                                      {key === "all" ? "全部" : key === "today" ? "今日" : key === "thisMonth" ? "本月" : "本周"}
                                    </button>
                                    );
                                  })}
                              </div>
                              <Dropdown
                                value={filter.fan}
                                onChange={(fanUid) => {
                                  const next = { ...filter, fan: fanUid };
                                  setBlindBoxFilters((prev) => ({ ...prev, [bb.gift_id]: next }));
                                  const dateParam = next.dateRange !== "all" ? `dateRange=${next.dateRange}` : "";
                                  const fanParam = next.fan ? `fan=${next.fan}` : "";
                                  const params = [dateParam, fanParam].filter(Boolean).join("&");
                                  void refreshBlindBox(bb.gift_id, `/api/anchor/gifts${params ? `?${params}` : ""}`);
                                }}
                                className="rounded-full border border-gray-300 bg-gray-100 px-2.5 py-1 text-[11px] text-gray-700 outline-none"
                                selectedClassName={theme.accent}
                                options={[
                                  { value: "", label: "全部粉丝" },
                                  // 选择了具体时间段时用 bb.anchors（服务器已按该时间段过滤列表与数量），
                                  // 选择"全部"时用完整粉丝列表（保留切换粉丝的能力）
                                  ...(filter.dateRange !== "all" ? bb.anchors : (fullBlindBoxAnchors[bb.gift_id] ?? bb.anchors)).map((a) => ({
                                    value: String(a.ruid),
                                    label: `${a.rname} (${a.count})`,
                                  })),
                                ]}
                              />
                            </div>

                            {/* Row 3: 统计数据 */}
                            <div className="flex items-center justify-between gap-3 px-1 py-1 text-xs">
                              <span className="text-gray-500">单价 <b className="text-gray-800">{blindPrice}</b></span>
                              <span className="text-gray-500">共 <b className="text-gray-800">{bb.drawCount}</b> 次</span>
                              <span className="text-gray-500">花费 <b className="text-gray-800">{totalSpent}</b></span>
                              <span className="text-gray-500">爆出 <b className="text-gray-800">{totalEarned}</b></span>
                              <span className={`font-bold text-sm ${profit >= 0 ? "text-green-600" : "text-red-500"}`}>
                                {profit >= 0 ? "+" : ""}{profit}
                              </span>
                            </div>

                            {/* 礼品明细 */}
                            {bb.gifts.length > 0 && (
                              <div className="mt-2 overflow-hidden rounded-lg border border-gray-200">
                                <table className="w-full border-collapse text-left text-sm">
                                  <thead className="bg-gray-50 text-gray-500">
                                    <tr>
                                      <th className="pl-3 pr-2 py-2 font-medium w-[45%]">爆出礼物</th>
                                      <th className="px-2 py-2 font-medium text-right w-[15%]">单价</th>
                                      <th className="px-2 py-2 font-medium text-right w-[15%]">数量</th>
                                      <th className="px-2 py-2 font-medium text-right w-[25%]">小计</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {bb.gifts
                                      .filter(g => g.num > 0)
                                      .sort((a, b) => b.hamster - a.hamster)
                                      .map((gift) => {
                                        // "浪漫城堡"仅在选中"所有粉丝"时支持打开粉丝城堡清单
                                        const castleClickable = gift.name === "浪漫城堡" && filter.fan === "";
                                        return (
                                        <tr
                                          key={`${gift.gift_id}_${gift.name}`}
                                          className={`border-t border-gray-100 bg-white ${castleClickable ? "cursor-pointer hover:bg-gray-50" : ""}`}
                                          onClick={castleClickable ? () => openCastleModal(bb.name, bb.castleFans ?? []) : undefined}
                                        >
                                          <td className="pl-3 pr-2 py-2">
                                            <div className="flex items-center gap-2">
                                              {gift.img && <img src={fixImageUrl(gift.img)} alt="" className="w-5 h-5 rounded flex-shrink-0" />}
                                              <span className="font-medium text-xs">{gift.name}</span>
                                              {castleClickable && (
                                                <span className="text-[10px] text-blue-600/80 border border-blue-600/30 rounded px-1 py-px">粉丝清单</span>
                                              )}
                                            </div>
                                          </td>
                                          <td className="px-2 py-2 text-right text-xs">{gift.hamster / (gift.num || 1) / 50}</td>
                                          <td className="px-2 py-2 text-right text-xs">{gift.num}</td>
                                          <td className="px-2 py-2 text-right text-xs">{gift.hamster / 50}</td>
                                        </tr>
                                        );
                                      })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                            </div>
                          </div>
                        );
                      })}

                    {/* 全部盲盒卡片（末尾）：下拉选"全部盲盒合计"或指定盲盒。
                        仅统计 admin「盈亏」勾选的盲盒（blindBoxProfitStats），与上方「卡片」勾选的单独卡片独立 */}
                    {blindBoxProfitStats && blindBoxProfitStats.length > 0 && (() => {
                      const isAllBoxes = allBoxFilter === "";
                      const selId = allBoxFilter === "" ? null : Number(allBoxFilter);
                      const boxes = selId === null
                        ? blindBoxProfitStats
                        : blindBoxProfitStats.filter((b2) => b2.gift_id === selId);
                      const agg = boxes.reduce(
                        (acc, b2) => {
                          acc.drawCount += b2.drawCount;
                          acc.cost += b2.cost;
                          acc.totalHamster += b2.totalHamster;
                          acc.profit += b2.profit;
                          return acc;
                        },
                        { drawCount: 0, cost: 0, totalHamster: 0, profit: 0 },
                      );
                      const aggSpent = agg.cost / 50;
                      const aggEarned = agg.totalHamster / 50;
                      const aggProfit = agg.profit / 50;
                      // 礼物明细：选"全部盲盒"时按盲盒分组显示（每个盲盒的礼物聚在一起），
                      // 选单个盲盒时只显示该盲盒礼物；礼物统一按爆出价值降序
                      const mergedGifts = boxes
                        .map((b2) => ({
                          gift_id: b2.gift_id,
                          boxName: b2.name || `盲盒_${b2.gift_id}`,
                          boxImg: b2.img,
                          gifts: b2.gifts
                            .filter((g) => g.num > 0)
                            .sort((a, b) => b.hamster - a.hamster),
                        }))
                        .filter((grp) => grp.gifts.length > 0);
                      // 粉丝筛选下拉选项：选单个盲盒用该盒主播列表；选"全部盲盒"按 uid 跨盒聚合
                      const fanOptions = (() => {
                        if (!isAllBoxes) return boxes[0].anchors ?? [];
                        const byUid = new Map<number, { ruid: number; rname: string; count: number }>();
                        for (const a of boxes.flatMap((b2) => b2.anchors ?? [])) {
                          const e = byUid.get(a.ruid);
                          if (e) { e.count += a.count; }
                          else byUid.set(a.ruid, { ruid: a.ruid, rname: a.rname, count: a.count });
                        }
                        return [...byUid.values()];
                      })();
                      const theme = ALL_BOXES_THEME;
                      const filter = getBlindBoxFilter(ALL_BOXES_KEY);
                      const toggleGroup = (gid: number) => {
                        setOpenBoxGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(gid)) next.delete(gid);
                          else next.add(gid);
                          return next;
                        });
                      };
                      return (
                        <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
                          {/* 盲盒名称位置：下拉框（全部盲盒 + 每个查询盲盒） */}
                          <div className={`flex items-center gap-2 rounded-t-xl border-b px-2 py-2 ${theme.header}`}>
                            <Dropdown
                              value={allBoxFilter}
                              onChange={setAllBoxFilter}
                              className="rounded-lg border border-white/30 bg-black/40 px-2 py-1 text-sm font-semibold text-white outline-none"
                              selectedClassName="bg-black text-white"
                              options={[
                                { value: "", label: "全部盲盒" },
                                ...blindBoxProfitStats.map((b2) => ({
                                  value: String(b2.gift_id),
                                  label: (
                                    <span className="inline-flex items-center gap-1.5">
                                      {b2.img && <img src={fixImageUrl(b2.img)} alt="" className="w-4 h-4 rounded flex-shrink-0" />}
                                      {b2.name || `盲盒_${b2.gift_id}`}
                                    </span>
                                  ),
                                })),
                              ]}
                            />
                            {(refreshingBoxId === ALL_BOXES_KEY || loading) && (
                              <span
                                aria-label="刷新中"
                                className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-white"
                              />
                            )}
                            <span className="ml-auto shrink-0 text-xs opacity-70 inline-flex items-center gap-1">
                              {(() => {
                                const dd = boxes
                                  .flatMap((b2) => (b2.dateRange ? [b2.dateRange.start, b2.dateRange.end] : []))
                                  .sort();
                                return dd.length > 0 ? `${dd[0].replace(/-/g, ".")} - ${dd[dd.length - 1].replace(/-/g, ".")}` : "无数据";
                              })()}
                            </span>
                          </div>
                          <div className="p-2">
                          {/* 时间筛选 + 粉丝分析：与上方单个盲盒卡片一致的控件 */}
                          <div className="grid grid-cols-2 gap-2 mb-2">
                            <div className="flex overflow-hidden rounded-lg border border-gray-200">
                              {(["all", "thisMonth", "thisWeek", "today"] as const).map((key) => {
                                const disabled = key === "today" && !displaySupported;
                                return (
                                  <button
                                    key={key}
                                    aria-disabled={disabled}
                                    title={disabled ? todayDisabledHint : undefined}
                                    onClick={() => {
                                      if (disabled) {
                                        showGlobalToast(todayDisabledHint);
                                        return;
                                      }
                                      const next = { ...filter, dateRange: key };
                                      setBlindBoxFilters((prev) => ({ ...prev, [ALL_BOXES_KEY]: next }));
                                      const dateParam = key !== "all" ? `dateRange=${key}` : "";
                                      const fanParam = next.fan ? `fan=${next.fan}` : "";
                                      const params = [dateParam, fanParam].filter(Boolean).join("&");
                                      void refreshBlindBox(ALL_BOXES_KEY, `/api/anchor/gifts${params ? `?${params}` : ""}`);
                                    }}
                                    className={`flex-1 px-1 py-1 text-[10px] whitespace-nowrap transition ${
                                      filter.dateRange === key
                                        ? theme.accent
                                        : disabled
                                          ? "bg-gray-100 text-gray-400 cursor-not-allowed"
                                          : "bg-white text-gray-600 hover:bg-gray-50"
                                    }`}
                                  >
                                    {key === "all" ? "全部" : key === "today" ? "今日" : key === "thisMonth" ? "本月" : "本周"}
                                  </button>
                                );
                              })}
                            </div>
                            <Dropdown
                              value={filter.fan}
                              onChange={(fanUid) => {
                                const next = { ...filter, fan: fanUid };
                                setBlindBoxFilters((prev) => ({ ...prev, [ALL_BOXES_KEY]: next }));
                                const dateParam = next.dateRange !== "all" ? `dateRange=${next.dateRange}` : "";
                                const fanParam = next.fan ? `fan=${next.fan}` : "";
                                const params = [dateParam, fanParam].filter(Boolean).join("&");
                                void refreshBlindBox(ALL_BOXES_KEY, `/api/anchor/gifts${params ? `?${params}` : ""}`);
                              }}
                              className="rounded-full border border-gray-300 bg-gray-100 px-2.5 py-1 text-[11px] text-gray-700 outline-none"
                              selectedClassName={theme.accent}
                              options={[
                                { value: "", label: "全部主播" },
                                ...fanOptions.map((a) => ({
                                  value: String(a.ruid),
                                  label: `${a.rname} (${a.count})`,
                                })),
                              ]}
                            />
                          </div>
                          {/* 统计 */}
                          <div className="flex items-center justify-between gap-3 px-1 py-1 text-xs">
                            <span className="text-gray-500">共 <b className="text-gray-800">{agg.drawCount}</b> 次</span>
                            <span className="text-gray-500">花费 <b className="text-gray-800">{Math.round(aggSpent)}</b></span>
                            <span className="text-gray-500">爆出 <b className="text-gray-800">{Math.round(aggEarned)}</b></span>
                            <span className={`font-bold text-sm ${aggProfit >= 0 ? "text-green-600" : "text-red-500"}`}>
                              {aggProfit >= 0 ? "+" : ""}{Math.round(aggProfit)}
                            </span>
                          </div>
                          {/* 礼物明细 */}
                          {mergedGifts.length > 0 && (
                            <div className="mt-2 overflow-hidden rounded-lg border border-gray-200">
                              <table className="w-full border-collapse text-left text-sm">
                                <thead className="bg-gray-50 text-gray-500">
                                  <tr>
                                    <th className="pl-3 pr-2 py-2 font-medium w-[45%]">爆出礼物</th>
                                    <th className="px-2 py-2 font-medium text-right w-[15%]">单价</th>
                                    <th className="px-2 py-2 font-medium text-right w-[15%]">数量</th>
                                    <th className="px-2 py-2 font-medium text-right w-[25%]">小计</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {mergedGifts.map((grp, gi) => {
                                    const groupOpen = isAllBoxes ? openBoxGroups.has(grp.gift_id) : true;
                                    return (
                                    <Fragment key={grp.gift_id}>
                                      {/* 盲盒分组头：选"全部盲盒"时可点击展开/折叠（默认折叠），选单个盲盒不折叠 */}
                                      <tr
                                        className={gi === 0 ? "bg-gray-50" : "border-t border-gray-100 bg-gray-50"}
                                        onClick={isAllBoxes ? () => toggleGroup(grp.gift_id) : undefined}
                                        style={isAllBoxes ? { cursor: "pointer" } : undefined}
                                      >
                                        <td colSpan={4} className="px-3 py-1.5">
                                          <div className="flex items-center gap-1.5">
                                            {isAllBoxes && (
                                              <span className={`text-[10px] text-gray-500 transition-transform ${groupOpen ? "rotate-90" : ""}`}>▶</span>
                                            )}
                                            {grp.boxImg && <img src={fixImageUrl(grp.boxImg)} alt="" className="w-4 h-4 rounded flex-shrink-0" />}
                                            <span className="font-medium text-xs">{grp.boxName}</span>
                                            {isAllBoxes && (
                                              <span className="ml-auto text-[10px] text-gray-500">{groupOpen ? "收起" : "展开"}</span>
                                            )}
                                          </div>
                                        </td>
                                      </tr>
                                      {groupOpen && (
                                        <Fragment key={`${grp.gift_id}_rows`}>
                                          {grp.gifts.map((gift) => (
                                            <tr key={`${grp.gift_id}_${gift.name}`} className="border-t border-gray-100 bg-white">
                                              <td className="pl-3 pr-2 py-2">
                                                <div className="flex items-center gap-2">
                                                  {gift.img && <img src={fixImageUrl(gift.img)} alt="" className="w-5 h-5 rounded flex-shrink-0" />}
                                                  <span className="font-medium text-xs">{gift.name}</span>
                                                </div>
                                              </td>
                                              <td className="px-2 py-2 text-right text-xs">{gift.hamster / (gift.num || 1) / 50}</td>
                                              <td className="px-2 py-2 text-right text-xs">{gift.num}</td>
                                              <td className="px-2 py-2 text-right text-xs">{gift.hamster / 50}</td>
                                            </tr>
                                          ))}
                                        </Fragment>
                                      )}
                                    </Fragment>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          )}
                          </div>
                        </div>
                      );
                    })()}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-black/10 bg-[#f9f4ea] p-4">
                      <div className="text-sm text-black/35">暂无盲盒记录</div>
                    </div>
                  )}

                  {/* 从「展示」页迁移过来的弹幕类模块（盲盒盈亏·弹幕查询 / 弹幕互动）：
                      归入盲盒页末尾更符合逻辑；逻辑与画布分区共用同一 DisplayPanel 实现 */}
                  {displaySupported && (
                    <div className="mt-6">
                      <DisplayPanel mid={mid} isLocalAccount={isLocalAccount} showToast={showToast} part="danmaku" />
                    </div>
                  )}
                </>
              )}

              {/* 展示 tab（直播展示画布：入场/礼物/高级动画）—— 仅 Windows 桌面可用 */}
              {displaySupported && activeTab === "display" && (
                <DisplayPanel mid={mid} isLocalAccount={isLocalAccount} showToast={showToast} part="display" />
              )}

              {/* 礼物截图 tab */}
              {activeTab === "gift_screenshot" && (
                <div className="space-y-6">
                  <GiftScreenshotPanel
                    records={stats.records}
                    anchorName={anchorName}
                    anchorFace={anchorFace}
                    fanFaces={fanFaces}
                    yesterdayAvailable={yesterdayAvailable}
                    mid={mid}
                    uname={uname}
                  />
                  <GiftReplayPanel
                    anchorName={anchorName}
                    anchorFace={anchorFace}
                    anchorUid={mid}
                  />
                  <RawRecordPanel mid={mid} />
                </div>
              )}

              {/* 其他数据 tab */}
              {activeTab === "other" && (
                <div className="space-y-4">
                  {/* 活动素材下载（置顶）：预览 + 跨平台下载；无素材则不显示该卡片 */}
                  {activityMaterials.length > 0 && (
                    <article className="rounded-xl border border-black/10 bg-white/80 p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                      <h3 className="text-base font-bold tracking-tight mb-3 inline-flex items-center gap-1.5">
                        活动素材下载
                        {materialFolderSupported && <FolderIconButton variant="material" />}
                      </h3>
                      {/* 每行 3 个素材 */}
                      <div className="grid grid-cols-3 gap-2">
                        {activityMaterials.map((mat, i) => (
                          <div key={i} className="rounded-lg border border-black/10 bg-white p-2 flex flex-col items-center gap-2">
                            <div className="w-full aspect-square rounded bg-black/[0.03] flex items-center justify-center overflow-hidden">
                              <img src={materialSrcUrl(mat.url)} alt={mat.name} className="max-w-full max-h-full object-contain" loading="lazy" />
                            </div>
                            <div className="w-full text-xs text-black/70 text-center truncate" title={mat.name}>{mat.name || "未命名"}</div>
                            <button
                              onClick={() => downloadMaterial(i, mat)}
                              disabled={downloadingMaterial !== null}
                              className="w-full rounded-lg bg-[#1f1c17] py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                            >
                              {downloadingMaterial === i ? "下载中…" : `下载（${materialClicks[mat.url] ?? 0}）`}
                            </button>
                          </div>
                        ))}
                      </div>
                    </article>
                  )}

                  {/* 从帮助页迁移过来的工具卡片（复活曲截图 / 多人接力PK医药费） */}
                  {otherToolsExtra}

                  {/* 活动抽奖：紧跟在「抽奖」卡片下方；与「抽奖」互不相关，定期收集参与信息、线下开奖后公布 */}
                  <ActivityLotteryCard
                    mid={mid ?? 0}
                    uname={uname ?? ""}
                    revenue30d={activityRevenue30d}
                    isServerAccount={isServerAccount}
                  />

                  {stats.otherStats ? (
                    <>
                      {/* 活跃天数统计 */}
                      <article className="rounded-xl border border-black/10 bg-white/80 p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                        <h3 className="text-base font-bold tracking-tight mb-3 inline-flex items-center gap-1">活跃天数<InfoHint text="最长只有最近3年记录" /></h3>
                        <div className="grid grid-cols-2 gap-2">
                          <div className="rounded-lg border border-black/10 bg-[#eef3fb] p-3">
                            <div className="text-xs text-black/70">收礼总天数</div>
                            <div className="mt-1 text-2xl font-semibold">{stats.otherStats.dayStats.totalDays} <span className="text-sm font-normal text-black/45">天</span></div>
                          </div>
                          <div className="rounded-lg border border-black/10 bg-[#eef3fb] p-3">
                            <div className="text-xs text-black/70">连续收礼最长</div>
                            <div className="mt-1 text-2xl font-semibold">{stats.otherStats.dayStats.maxConsecutiveDays} <span className="text-sm font-normal text-black/45">天</span></div>
                          </div>
                        </div>
                      </article>

                      {/* 粉丝送礼详情 */}
                      <article className="rounded-xl border border-black/10 bg-white/80 p-4 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur">
                        <h3 className="text-base font-bold tracking-tight mb-3">粉丝送礼详情</h3>
                        {stats.otherStats.fanStats.length > 0 ? (
                          <div className="space-y-2">
                            {stats.otherStats.fanStats.slice(0, 20).map((fan) => (
                              <div key={fan.uid} className="rounded-lg border border-black/10 bg-white p-3">
                                <div className="flex items-center justify-between">
                                  <span className="text-sm font-medium">{fan.uname}</span>
                                </div>
                                <div className="mt-1 space-y-1 text-xs text-black/55">
                                  <div>共 {fan.totalDays} 天来给你送礼物</div>
                                  {fan.maxConsecutiveDays > 0 && (
                                    <div>
                                      连续 {fan.maxConsecutiveDays} 天来给你送礼物
                                      {fan.consecutiveStart && fan.consecutiveEnd && (
                                        <span className="text-black/35 ml-1">
                                          ({fan.consecutiveStart.replace(/-/g, ".")} - {fan.consecutiveEnd.replace(/-/g, ".")})
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="rounded-lg border border-black/10 bg-[#f9f4ea] p-3">
                            <div className="text-xs text-black/35">暂无粉丝记录</div>
                          </div>
                        )}
                      </article>
                    </>
                  ) : (
                    <article className="rounded-xl border border-black/10 bg-white/80 p-6 shadow-[0_20px_80px_rgba(31,28,23,0.08)] backdrop-blur text-center">
                      <div className="text-sm text-black/45">正在加载其他数据...</div>
                    </article>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* 活动素材保存失败（移动端插件不可用）时的长按保存预览 */}
      {materialPreview && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm px-6" onClick={() => setMaterialPreview(null)}>
          <div className="flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <img src={materialPreview.url} alt={materialPreview.name} className="max-h-[60vh] max-w-full rounded-lg bg-white object-contain" />
            <p className="text-xs text-white/80">长按图片保存到相册</p>
            <button
              onClick={() => setMaterialPreview(null)}
              className="rounded-lg bg-white/90 px-5 py-1.5 text-xs font-medium text-black/80 hover:bg-white transition"
            >
              关闭
            </button>
          </div>
        </div>,
        document.body,
      )}

      {/* 礼物清单保存图片弹窗 */}
      {showGiftSaveModal && giftSummaryFiltered.length > 0 && (
        <GiftSaveModal
          gifts={giftSummaryFiltered}
          totalTypes={giftSummaryFiltered.length}
          totalCount={giftSummaryFiltered.reduce((s, g) => s + g.num, 0)}
          totalHamster={giftSummaryFiltered.reduce((s, g) => s + g.hamster, 0)}
          dateRangeStr={giftListDateStr}
          fanName={giftListFanName}
          onClose={() => setShowGiftSaveModal(false)}
        />
      )}

      {/* 粉丝头像气泡分布图 */}
      {fanBubbleData && (
        <AvatarBubbleChart
          items={fanBubbleData.items}
          title={fanBubbleData.title}
          loading={fanBubbleData.loading}
          loadingText={fanBubbleData.loadingText}
          onClose={() => setFanBubbleData(null)}
        />
      )}

      {/* 浪漫城堡粉丝清单 */}
      {castleModal && (
        <CastleStatModal
          boxName={castleModal.name}
          fans={castleModal.fans}
          fanFaces={fanFaces}
          onClose={() => setCastleModal(null)}
        />
      )}
    </div>
  );
});

export default AnchorDataModule;