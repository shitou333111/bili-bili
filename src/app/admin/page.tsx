"use client";

import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from "react";
import { serverApiUrl, serverPost, isTauri, pageUrl } from "@/lib/server-api";
import { getPlatform } from "@/lib/platform";
import { fetchMedicalRoomId } from "@/lib/medical-client";
import { dataFetch } from "@/lib/client-fetch";
import SafeAreaStyler from "@/components/SafeAreaStyler";
import WindowTitleBar from "@/components/WindowTitleBar";
import LotteryScanAdmin from "@/components/LotteryScanAdmin";
import BaoListenerAdmin from "@/components/BaoListenerAdmin";
import MedicalGuardAdmin from "@/components/MedicalGuardAdmin";
import MusicAccountAdmin from "@/components/MusicAccountAdmin";


function fixImageUrl(url: string): string {
  if (!url) return "";
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return url.replace("http://", "https://");
  return url;
}

/**
 * 打开主播直播间：记录里有 roomId 时直接用，缺失时复用项目已有的
 * fetchMedicalRoomId（/api/medical/room-id，getRoomInfoOld）按 UID 查询。
 */
async function openMicroLightRoom(uid: number, roomId?: number) {
  let target = Number(roomId) || 0;
  if (!target && uid > 0) {
    const room = await fetchMedicalRoomId(uid).catch(() => null);
    target = room?.data?.roomid ?? 0;
  }
  if (!target) {
    window.alert("未找到该主播的直播间");
    return;
  }
  const platform = await getPlatform();
  const appScheme = `bilibili://live/${target}`;
  const webUrl = `https://live.bilibili.com/${target}`;
  if (platform.isNative) {
    let opened = false;
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      try {
        await openUrl(appScheme);
        opened = true;
      } catch {
        try {
          await openUrl(webUrl);
          opened = true;
        } catch { /* ignore */ }
      }
    } catch { /* plugin-opener 不可用，降级到 window.open */ }
    if (opened) return;
  }
  try {
    const schemeWin = window.open(appScheme, "_blank");
    setTimeout(() => {
      try {
        if (schemeWin) schemeWin.location.href = webUrl;
      } catch { /* ignore cross-origin */ }
    }, 1200);
  } catch {
    window.open(webUrl, "_blank");
  }
}

/**
 * 将活动链接中具体的 room_id / uid 数值自动替换为 {room_id} / {uid} 占位符，
 * 便于管理员直接粘贴带真实参数的链接，无需手动改写。
 * 只匹配查询参数 room_id / uid（大小写敏感，且前面必须是 ? 或 &），
 * 因此 {room_id} 等占位符、ruid / anchor_uid 等无关参数都不会被误改。
 */
function toActivityUrlTemplate(url: string): string {
  if (!url) return url;
  return url
    .replace(/([?&]room_id=)\d+/g, "$1{room_id}")
    .replace(/([?&]uid=)\d+/g, "$1{uid}");
}

/** unix 秒 → date（仅日期）输入框值 */
function tsToDateInput(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** date（仅日期）输入框值 → 该日 0 点的 unix 秒 */
function dateStartToTs(value: string): number | undefined {
  if (!value) return undefined;
  const ts = Math.floor(new Date(`${value}T00:00:00`).getTime() / 1000);
  return Number.isFinite(ts) ? ts : undefined;
}

/** date（仅日期）输入框值 → 该日 24 点（次日 0 点）的 unix 秒 */
function dateEndToTs(value: string): number | undefined {
  if (!value) return undefined;
  const ts = Math.floor(new Date(`${value}T24:00:00`).getTime() / 1000);
  return Number.isFinite(ts) ? ts : undefined;
}

type UserDevice = {
  platform: string;
  brand?: string;
  os?: string;
  osVersion?: string;
  browser?: string;
  browserVersion?: string;
  lastSeen: string;
};

type User = {
  sid: string;
  uname: string;
  mid: number;
  face?: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  lastUpload?: string;
  isCurrent: boolean;
  isLocal?: boolean;
  /** 最近使用平台：web/desktop/android/ios */
  platform?: string;
  /** 设备记录列表（按最近使用排序） */
  devices?: UserDevice[];
  /** 是否为主播（三态）：streamer=有收益记录 / non-streamer=已确认无收益 / unknown/undefined=未判定 */
  streamerStatus?: "streamer" | "non-streamer" | "unknown";
};

/** 用户统计（不依赖逐用户扫描，上万用户时也能快速返回） */
type UserStats = {
  total: number;
  local: number;
  platforms: { web: number; desktop: number; android: number; ios: number; unknown: number };
  recent7d: number;
  recent30d: number;
};

/** 平台代号 → 中文名 */
const PLATFORM_LABEL: Record<string, string> = {
  web: "web",
  desktop: "电脑",
  android: "安卓",
  ios: "iOS",
};

/** 设备记录 → 概要文本（如「Xiaomi 25102RKBEC · Android 14 · Chrome」），平台由标签单独展示 */
function deviceSummary(d: UserDevice): string {
  const parts = [
    d.brand,
    [d.os, d.osVersion].filter(Boolean).join(" ") || undefined,
    d.browser,
  ].filter(Boolean);
  return parts.join(" · ");
}

/** 最新使用的平台（devices[0] 为最新记录），无信息返回 undefined */
function latestPlatform(u: User): string | undefined {
  return u.devices?.[0]?.platform ?? u.platform;
}

/** 盲盒内礼物明细（含过期盲盒的完整信息，可手动补充奖励礼物） */
type BlindBoxGiftItemData = {
  gift_id: number;
  gift_name: string;
  /** 电池单价 */
  price: number;
  gift_img?: string;
  /** B站 爆出概率（原始百分比字符串，如 "6.24%"） */
  chance?: string;
  /** true = 额外奖励礼物：只计价值，成本 0 */
  is_reward?: boolean;
};
type BlindBoxItem = {
  /** 客户端本地唯一 key（不持久化，仅用于折叠状态等 UI 稳定性） */
  _k?: string;
  id: number;
  name: string;
  icon: string;
  /** 盲盒单价（电池）；0/缺失回退礼物目录 */
  blind_price?: number;
  /** 礼物明细（兼容字段：各 variant 合并去重；新代码优先读 variants） */
  gifts?: BlindBoxGiftItemData[];
  /** 一类盲盒的多个 gift_id：每个 variant 有自己的 gift_id 与可爆礼物列表 */
  variants?: BlindBoxVariantData[];
};

/** 一类盲盒中的一个 gift_id（不同直播间同类盲盒 gift_id 不同）及其可爆礼物列表 */
type BlindBoxVariantData = {
  id: number;
  gifts?: BlindBoxGiftItemData[];
};

/** 盲盒卡片本地唯一 key 生成器（不持久化，服务端保存时会丢弃） */
let boxKeySeq = 0;
function nextBoxKey(): string {
  boxKeySeq += 1;
  return `bb_${Date.now().toString(36)}_${boxKeySeq}`;
}
type ActivityItem = {
  active?: boolean;
  name?: string;
  start_time?: number;
  end_time?: number;
  products?: string[];
  materials?: string[];
};

type RecommendedAnchorItem = {
  uid: number;
  uname: string;
  face?: string;
  room_id: number;
  visible: boolean;
  order: number;
};

/** 模拟器活动入口配置项（仅外部模拟器网页） */
type SimulatorActivityItem = {
  id: string;
  title: string;
  entryImage: string;
  urlTemplate: string;
  enabled: boolean;
  /** 分类：工坊 / 盲盒（「所有模拟器」目录分组） */
  category: "workshop" | "blindbox";
  /** 是否在 /moniqi 首页直接展示可玩窗口（多个按本列表从上到下顺序） */
  homeVisible: boolean;
};

type FirstScreenNoticeData = {
  enabled: boolean;
  title: string;
  content: string;
  revision: number;
};

type AdminConfigData = {
  current_activity_blind_box_ids: number[];
  blind_boxes: BlindBoxItem[];
  /** 盲盒盈亏查询配置：可被查询盈亏的盲盒 id 列表 */
  blind_box_profit_ids: number[];
  synthesis_activities: ActivityItem[];
  recommended_anchors: RecommendedAnchorItem[];
  real_activity_url: string;
  simulator_activities: SimulatorActivityItem[];
  /** 首屏通知：冷启动弹窗，revision 递增后已读用户会再次收到 */
  first_screen_notice: FirstScreenNoticeData;
  announcement: string;
  faq: FaqItemData[];
  /** 帮助页投票卡片（显示开关 / 开启开关 / 主题 / 说明 / 按钮文字） */
  vote: VoteConfigData;
  /** 主播活动素材（名字 + 链接地址），显示在「主播」页「其他」tab 顶部供预览/下载 */
  anchor_activity_materials: AnchorMaterialItemData[];
  /** 帮助页「扫码加入微信群」二维码图片链接（留空则回退 /feedback.jpg） */
  wechat_qr_url: string;
  /** 官方入场提示列表（名称 + 视频地址 + JSON 地址），主播面板「入场提示」单选使用 */
  official_entry_styles: OfficialEntryItemData[];
  /** 红包礼物列表（管理员手动维护；用于标记消费记录中的红包礼物） */
  red_pocket_gifts: RedPocketGiftItemData[];
};

/** admin「红包礼物列表」条目：gift_id + 名称（从礼物目录联想选择） */
type RedPocketGiftItemData = {
  id: number;
  name: string;
};

/** 帮助页投票卡片配置（管理员在 admin 页维护） */
type VoteConfigData = {
  /** 是否在帮助页显示投票卡片（不勾选则整卡不渲染） */
  visible: boolean;
  /** 是否开启投票（关闭后页面只显示「不可参加」） */
  enabled: boolean;
  /** 投票主题 */
  title: string;
  /** 主题说明 */
  description: string;
  /** 「赞成」按钮文字 */
  yesText: string;
  /** 「反对」按钮文字 */
  noText: string;
};

/** admin「官方入场提示」条目：B站官方入场动画（视频 + 配套 JSON） */
type OfficialEntryItemData = {
  /** 唯一 id（主播面板选中标识；保存时缺省则由服务器按下标补齐） */
  id: string;
  /** 展示名称（面板单选项文字） */
  name: string;
  /** 特效视频地址（web_mp4 直链） */
  video: string;
  /** 配套 JSON 地址（web_mp4_json） */
  json: string;
};

/** 备用药活动奖品（10 个槽位：special / consolation / p1..p8） */
type MicroLightPrizeData = {
  id: string;
  kind: "special" | "consolation" | "normal";
  name: string;
  giftId: number;
  img?: string;
  battery: number;
  prob: number;
  text: string;
};

/** 备用药活动「本月微光天使」 */
type MicroLightSponsorData = { uid: number; uname: string; face: string; note?: string };

type MicroLightConfigData = {
  enabled: boolean;
  seasonAuto: boolean;
  seasonId: number;
  drawWindowHours: number;
  /** 参与活动的最短 PK 计划时长（分钟）：短于该值的场次（如 10 分钟竞技局）不展示、不可抽 */
  minPkMinutes: number;
  monthlyWinCap: number;
  /** 本月奖金上限（电池）：本月累计中奖礼物价值超过该值时活动自动暂停；0 = 不限制 */
  monthlyBatteryCap: number;
  voidScoreThreshold: number;
  votesPerBattery: number;
  prizes: MicroLightPrizeData[];
  sponsors: MicroLightSponsorData[];
  updatedAt?: string;
  currentSeasonId?: number;
};

type MicroLightDrawData = {
  id: string;
  pkId: number;
  uid: number;
  uname: string;
  face?: string;
  roomId: number;
  month: string;
  pkEndTime: number;
  votes: number;
  rank: number;
  participants: number;
  secondVotes: number;
  playedFull: boolean;
  prizeId: string;
  prizeKind: "special" | "consolation" | "normal" | "none";
  prizeName: string;
  prizeText: string;
  prizeImg?: string;
  battery: number;
  drawnAt: string;
  status: "miss" | "pending" | "granted" | "void";
  note?: string;
};

/** 抽奖记录按主播归类后的分组 */
type MicroLightDrawGroup = {
  uid: number;
  uname: string;
  face?: string;
  roomId: number;
  draws: MicroLightDrawData[];
};

/** 把抽奖记录按主播 uid 分组（保持记录原始顺序） */
function groupMicroLightDraws(draws: MicroLightDrawData[]): MicroLightDrawGroup[] {
  const map = new Map<number, MicroLightDrawGroup>();
  for (const d of draws) {
    let g = map.get(d.uid);
    if (!g) {
      g = { uid: d.uid, uname: d.uname, face: d.face, roomId: d.roomId, draws: [] };
      map.set(d.uid, g);
    }
    g.draws.push(d);
  }
  return Array.from(map.values());
}

/** 折叠条标题：抽中礼物的汇总数目，如「共 2 件 · 送花花×1 · 情书×1」 */
function summarizeDrawPrizes(draws: MicroLightDrawData[]): string {
  const counts = new Map<string, number>();
  for (const d of draws) {
    if (d.status === "void" || d.prizeKind === "none") continue;
    const name = d.prizeName || "未知奖品";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (counts.size === 0) return "未中奖";
  const total = Array.from(counts.values()).reduce((sum, n) => sum + n, 0);
  const detail = Array.from(counts.entries())
    .map(([name, n]) => `${name}×${n}`)
    .join(" · ");
  return `共 ${total} 件 · ${detail}`;
}

/** 帮助页「常见问题」条目 */
type FaqItemData = { q: string; a: string };

/** 主播活动素材条目 */
type AnchorMaterialItemData = { name: string; url: string };

/** 活动抽奖配置（与 /lib/activity-lottery.ts 保持一致） */
type ActivityLotteryConfigData = {
  title: string;
  prize: string;
  minRevenue: number;
  status: "idle" | "open" | "closed";
  startedAt: string | null;
  closedAt: string | null;
  participants: Array<{ uid: number; uname: string; time: string; revenue30d?: number }>;
  winners: Array<{ uid: number; uname: string }>;
};

/** 读取本地保存的管理员会话 sid */
function getStoredAdminSid(): string | null {
  try {
    return typeof window !== "undefined" ? localStorage.getItem("bili_live_admin_sid") : null;
  } catch { return null; }
}

/**
 * 管理员 API 请求封装：始终附带 X-Admin-Sid 请求头。
 * Tauri 环境下使用 @tauri-apps/plugin-http（Rust 侧 HTTP，无 CORS 限制），
 * 否则前端与远程服务器跨源，原生 fetch 会被浏览器 CORS 策略拦截。
 */
async function adminFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const headers = { ...(options.headers as Record<string, string> | undefined), ...(getStoredAdminSid() ? { "X-Admin-Sid": getStoredAdminSid()! } : {}) };
  if (isTauri()) {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    return tauriFetch(url, { ...options, headers });
  }
  return fetch(url, { ...options, headers, credentials: "include" });
}

/** 配置管理子模块卡片：独立卡片 + 可折叠标题栏 + 标题栏右侧“保存配置”按钮 */
function ConfigCard({
  title,
  collapsed,
  onToggle,
  onSave,
  saved,
  children,
}: {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  onSave: () => void;
  saved: boolean;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-black/10 bg-white/70 p-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 items-center gap-1.5 text-xs font-semibold hover:text-black/80 transition"
        >
          <svg className={`w-3 h-3 shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" /></svg>
          <span className="truncate">{title}</span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {saved && <span className="text-[10px] text-[#2ecc71]">已保存 ✓</span>}
          <button
            onClick={onSave}
            className="rounded-lg bg-[#1f1c17] px-3 py-1 text-[11px] text-white font-medium hover:opacity-90 transition"
          >
            保存配置
          </button>
        </div>
      </div>
      {!collapsed && <div className="space-y-1.5">{children}</div>}
    </div>
  );
}

export default function AdminPage() {
  const [adminLoggedIn, setAdminLoggedIn] = useState(false);
  // 首次进入时静默校验/自动登录，期间不渲染登录框，避免“弹出后自动消失”的闪烁
  const [checking, setChecking] = useState(true);
  const [loginForm, setLoginForm] = useState({ password: "" });
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);

  const [users, setUsers] = useState<User[]>([]);
  const [config, setConfig] = useState<AdminConfigData | null>(null);
  // 最近一次成功保存的整份配置：保存单个模块时以它为基线，避免把其他模块未保存的编辑一起写入
  const savedConfigRef = useRef<AdminConfigData | null>(null);
  // 当前显示“已保存”的模块 id（只在该卡片上提示，不再全页面一起提示）
  const [savedSection, setSavedSection] = useState<string | null>(null);
  // 数据加载失败时显示错误提示（而非让组件崩溃）
  const [loadError, setLoadError] = useState(false);
  // 推荐主播管理
  const [newAnchorUid, setNewAnchorUid] = useState("");
  const [addingAnchor, setAddingAnchor] = useState(false);
  // 用户搜索
  const [userSearch, setUserSearch] = useState("");
  // 用户列表改为按需加载：首屏只取统计信息，点击“加载列表”才拉取完整列表
  const [usersStats, setUsersStats] = useState<UserStats | null>(null);
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [usersLoading, setUsersLoading] = useState(false);
  // 用户列表惰性渲染：先渲染前 50 条，滚动到底部再追加（避免上万用户时页面卡顿）
  const [userVisible, setUserVisible] = useState(50);
  useEffect(() => {
    // 搜索条件变化时重置可见数量
    setUserVisible(50);
  }, [userSearch]);
  // 从服务器拉取账号数据时的阻塞遮罩
  const [serverLoading, setServerLoading] = useState(false);
  // 礼物目录（用于盲盒按名称搜索：gift_id -> { name, img }）
  const [giftCatalog, setGiftCatalog] = useState<Record<number, { name: string; img: string }>>({});
  // 礼物单价映射（gift_id -> 电池单价），用于礼物明细联想自动填价
  const [giftPriceCatalog, setGiftPriceCatalog] = useState<Record<number, number>>({});
  // 盲盒名称搜索建议（当前展开的行索引）
  const [blindBoxSearchIndex, setBlindBoxSearchIndex] = useState<number | null>(null);
  // 盲盒卡片展开状态（按本地 key；默认全部折叠）
  const [expandedBoxKeys, setExpandedBoxKeys] = useState<Record<string, boolean>>({});
  // 图标链接编辑弹窗（点击图标弹出）
  const [iconEditor, setIconEditor] = useState<{ title: string; value: string; apply: (v: string) => void } | null>(null);
  // 盲盒礼物名称搜索建议（当前展开的 {box,v,gift} 行；gift === -1 表示搜 variant 自身的 gift_id）
  const [blindBoxGiftSearch, setBlindBoxGiftSearch] = useState<{ box: number; v: number; gift: number } | null>(null);
  // 正在从B站获取盲盒信息的位置（key = `${boxIdx}_${vIdx}`）
  const [fetchingBoxInfo, setFetchingBoxInfo] = useState<string | null>(null);
  // 合成产物名称搜索建议（当前展开的产品行）
  const [productSearch, setProductSearch] = useState<{ act: number; product: number } | null>(null);
  // 配置模块折叠状态：盲盒配置 / 模拟器活动配置 / 合成活动盈亏配置 / 常见问题 / 素材 默认折叠
  const [blindBoxCollapsed, setBlindBoxCollapsed] = useState(true);
  const [simulatorCollapsed, setSimulatorCollapsed] = useState(true);
  const [synthesisCollapsed, setSynthesisCollapsed] = useState(true);
  const [faqCollapsed, setFaqCollapsed] = useState(true);
  // 帮助页投票卡片配置：默认收起
  const [voteCollapsed, setVoteCollapsed] = useState(true);
  const [materialsCollapsed, setMaterialsCollapsed] = useState(true);
  // 官方入场提示列表（名称/视频地址/JSON 地址）：默认收起
  const [officialEntryCollapsed, setOfficialEntryCollapsed] = useState(true);
  // 红包礼物列表（手动维护）：默认收起
  const [redPocketCollapsed, setRedPocketCollapsed] = useState(true);
  // 红包礼物名称搜索建议（当前展开的行）
  const [redPocketGiftSearch, setRedPocketGiftSearch] = useState<number | null>(null);
  // 公告 / 微信群二维码 / 黑抽 / 推荐主播：保持原有默认展开状态
  const [firstScreenNoticeCollapsed, setFirstScreenNoticeCollapsed] = useState(false);
  const [announcementCollapsed, setAnnouncementCollapsed] = useState(false);
  const [wechatQrCollapsed, setWechatQrCollapsed] = useState(false);
  const [blackdrawCollapsed, setBlackdrawCollapsed] = useState(false);
  const [recommendedCollapsed, setRecommendedCollapsed] = useState(false);
  // 素材本地文件上传中的条目（null = 无上传中；text 显示进度文案）
  const [materialUploading, setMaterialUploading] = useState<{ idx: number; text: string } | null>(null);
  // 帮助页微信群二维码上传进度（null = 未上传中）
  const [qrUploading, setQrUploading] = useState<string | null>(null);
  // ===== 帮助页「赞助作者」名单 =====
  const [supportSponsors, setSupportSponsors] = useState<Array<{ uid: number; amount: number; uname?: string }>>([]);
  const [supportSponsorUid, setSupportSponsorUid] = useState("");
  const [supportSponsorAmount, setSupportSponsorAmount] = useState("");
  const [supportSponsorBusy, setSupportSponsorBusy] = useState(false);
  const [supportSponsorSaved, setSupportSponsorSaved] = useState(false);
  // 昵称赞助者（不填 UID，uid 固定 0；帮助页名单最下方、头像固定爱心 emoji）
  const [supportAnonName, setSupportAnonName] = useState("匿名赞助者");
  const [supportAnonAmount, setSupportAnonAmount] = useState("");
  const [supportAnonSaved, setSupportAnonSaved] = useState(false);

  // 抽奖记录（管理后台左下角模块）
  const [lotteryRecords, setLotteryRecords] = useState<
    Array<{ mid: number; uname: string; drawnAt: string; won: boolean; prize: string; odds: string; rewardGranted: boolean }>
  >([]);
  // 服务器当前抽奖概率配置（admin 可改，改后所有平台立即生效）
  const [lotteryOddsDenom, setLotteryOddsDenom] = useState(20);
  const [lotteryDenomInput, setLotteryDenomInput] = useState("20");
  const [lotterySavingConfig, setLotterySavingConfig] = useState(false);
  // 抽奖状态三态：all=全部开放（帮助页入口可见）；paused=已暂停；anchor=仅主播（帮助页入口不隐藏，未抽奖用户显示提醒，仅主播页入口可抽）
  const [lotteryMode, setLotteryMode] = useState<"all" | "paused" | "anchor">("all");
  const [lotteryToggling, setLotteryToggling] = useState(false);
  const [lotteryGrantingMid, setLotteryGrantingMid] = useState<number | null>(null);
  // ===== 活动抽奖（主播页「其他」tab，独立于上面的抽奖）=====
  const [activityLottery, setActivityLottery] = useState<ActivityLotteryConfigData | null>(null);
  const [activityTitleInput, setActivityTitleInput] = useState("");
  const [activityPrizeInput, setActivityPrizeInput] = useState("");
  const [activityMinRevenueInput, setActivityMinRevenueInput] = useState("0");
  const [activityWinnerInput, setActivityWinnerInput] = useState("");
  const [activitySaving, setActivitySaving] = useState(false);
  const [activityStatusBusy, setActivityStatusBusy] = useState(false);
  const [activityCopied, setActivityCopied] = useState(false);
  const [activitySaved, setActivitySaved] = useState(false);
  // 全局访问开关：disabled=true 时切断所有客户端对 /api/* 的访问（放行 /api/admin/*），用于出 BUG 时紧急止损
  const [globalSwitchDisabled, setGlobalSwitchDisabled] = useState(false);
  const [globalSwitchToggling, setGlobalSwitchToggling] = useState(false);
  // 网页端开关：webDisabled=true 时浏览器访问网页端只显示「请下载客户端」提示页（客户端不受影响）
  const [webSwitchDisabled, setWebSwitchDisabled] = useState(false);
  const [webSwitchToggling, setWebSwitchToggling] = useState(false);
  // 主播信息查询：输入 UID，一次并行调用直播间状态 + 昵称两个公开接口，整合去重后统一展示
  const [anchorUid, setAnchorUid] = useState("");
  const [anchorQuerying, setAnchorQuerying] = useState(false);
  const [anchorResult, setAnchorResult] = useState<{
    uid: number;
    uname: string;
    face: string;
    roomId: number; // 两个接口都返回房间号（roomid / room_id），去重后只取一个
    roomStatus: number | null; // 0=无房 / 1=有房（接口失败时为 null，不展示该徽章）
    live_status: number;
    title: string;
  } | null>(null);
  const [anchorError, setAnchorError] = useState("");
  // ===== 备用药活动（/120 多人 PK 安慰抽奖）=====
  const [microLight, setMicroLight] = useState<MicroLightConfigData | null>(null);
  const [microLightDraws, setMicroLightDraws] = useState<MicroLightDrawData[]>([]);
  const [microLightSaved, setMicroLightSaved] = useState(false);
  const [microLightCollapsed, setMicroLightCollapsed] = useState(true);
  // 奖品名称搜索建议（当前展开的奖品行）
  const [microLightPrizeSearch, setMicroLightPrizeSearch] = useState<number | null>(null);
  const [microLightSponsorUid, setMicroLightSponsorUid] = useState("");
  const [microLightSponsorQuerying, setMicroLightSponsorQuerying] = useState(false);
  const [microLightDrawMonth, setMicroLightDrawMonth] = useState("");
  const [microLightStatusSaving, setMicroLightStatusSaving] = useState<string | null>(null);
  /** 已展开的抽奖记录主播 uid（默认全部折叠） */
  const [expandedDrawUids, setExpandedDrawUids] = useState<Set<number>>(new Set());
  /** 抽奖记录刷新中（用于按钮动画反馈） */
  const [microLightRefreshing, setMicroLightRefreshing] = useState(false);
  // ===== 发医药费（/120 微信群配置 / 发放记录）=====
  type FeeGroupData = { id: string; name: string; image: string; memberCount?: number };
  const [feeGroups, setFeeGroups] = useState<FeeGroupData[] | null>(null);
  const [feeGroupsSaved, setFeeGroupsSaved] = useState(false);
  const [feeGroupsCollapsed, setFeeGroupsCollapsed] = useState(true);
  const [feeGroupUploading, setFeeGroupUploading] = useState<number | null>(null);

  const checkAdminSession = useCallback(async (): Promise<boolean> => {
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/session"));
      const data = await res.json();
      if (data.data?.valid) {
        setAdminLoggedIn(true);
        setChecking(false); // 已有有效会话，直接放行
        return true;
      }
    } catch { /* ignore */ }
    // 无有效会话：保持 checking，交由 silentLogin 尝试，避免登录框闪现
    return false;
  }, []);

  // 静默登录：有已保存的密码则后台自动验证，避免重复弹出密码框（跨源 cookie 未持久化时的兜底）
  const silentLogin = useCallback(async () => {
    const cred = typeof window !== "undefined" ? localStorage.getItem("bili_live_admin_cred") : null;
    let ok = false;
    if (cred) {
      let password = "";
      try { password = atob(cred); } catch { password = ""; }
      if (password) {
        try {
          const data = (await serverPost<{ code: number; sid?: string }>(
            "/api/admin/login",
            { password },
          )) as any;
          if (data?.code === 0) {
            if (data.sid) {
              try { localStorage.setItem("bili_live_admin_sid", data.sid); } catch { /* ignore */ }
            }
            setAdminLoggedIn(true); ok = true;
          }
        } catch { /* ignore */ }
      }
    }
    setChecking(false); // 无论成败都结束 loading，失败则显示登录表单
    return ok;
  }, []);

  useEffect(() => {
    checkAdminSession().then((loggedIn) => {
      if (!loggedIn) silentLogin();
    });
  }, [checkAdminSession, silentLogin]);

  const loadData = useCallback(async () => {
    setLoadError(false);
    try {
      // 附带当前浏览器登录账号的 sid，用于默认选中当前用户
      const sid = typeof window !== "undefined" ? localStorage.getItem("bili_live_sid") : null;
      // 本机登录标识（稳定设备令牌），用于标记"本机登录"账号并置顶
      const deviceToken = typeof window !== "undefined"
        ? (localStorage.getItem("bili_live_device_token") ?? localStorage.getItem("bili_live_user_token") ?? "")
        : "";
      console.log("[admin] loadData: sid=", sid, "deviceToken=", deviceToken?.slice(0, 8) + "...");
      // 首屏只取统计信息：不拉取上万用户列表，也不逐个扫描用户目录
      const statsParams = new URLSearchParams({ stats: "1" });
      if (sid) statsParams.set("_sid", sid);
      if (deviceToken) statsParams.set("_device_token", deviceToken);
      const statsUrl = `/api/admin/users?${statsParams.toString()}`;
      // 礼物目录只用于盲盒搜索/单价联想，体积较大：只取精简版（compact=1），
      // 且不放进下面的 await 里，避免首屏等它传输完才渲染。
      const catalogPromise = adminFetch(serverApiUrl("/api/gift-catalog?compact=1")).catch(() => null);
      const [statsRes, configRes] = await Promise.all([
        adminFetch(serverApiUrl(statsUrl)),
        adminFetch(serverApiUrl("/api/admin/config")),
      ]);
      const statsData = await statsRes.json();
      const configData = await configRes.json();
      if (statsData.code === 0) {
        setUsersStats(statsData.data?.stats ?? null);
      } else if (statsData.code === 403) {
        try { localStorage.removeItem("bili_live_admin_sid"); } catch { /* ignore */ }
        setAdminLoggedIn(false);
        setChecking(false);
        return;
      }

      if (configData.code === 0) {
        const data = configData.data ?? {};
        // 模拟器活动列表以 admin 配置（.data/admin-config.json）为唯一数据源，仅外部模拟器网页。
        const simActs: any[] = Array.isArray(data.simulator_activities) ? data.simulator_activities : [];
        // 数组字段全部兜底，避免老配置文件缺字段引发 TypeError: undefined.length
        const normalized: AdminConfigData = {
          current_activity_blind_box_ids: Array.isArray(data.current_activity_blind_box_ids)
            ? data.current_activity_blind_box_ids
            : [],
          blind_boxes: Array.isArray(data.blind_boxes)
            ? data.blind_boxes.map((b: any): BlindBoxItem => {
                const mapGift = (g: any): BlindBoxGiftItemData => ({
                  gift_id: Number(g?.gift_id) || 0,
                  gift_name: String(g?.gift_name ?? ""),
                  price: Number(g?.price) || 0,
                  gift_img: g?.gift_img ? String(g.gift_img) : undefined,
                  chance: g?.chance ? String(g.chance) : undefined,
                  is_reward: g?.is_reward === true,
                });
                const legacyGifts: BlindBoxGiftItemData[] = Array.isArray(b?.gifts) ? b.gifts.map(mapGift) : [];
                // 旧配置（单 gift_id）：gifts 迁移为唯一的 variant
                const variants: BlindBoxVariantData[] =
                  Array.isArray(b?.variants) && b.variants.length > 0
                    ? b.variants.map((v: unknown): BlindBoxVariantData => {
                        const vv = (v ?? {}) as Record<string, unknown>;
                        return {
                          id: Number(vv.id) || 0,
                          gifts: Array.isArray(vv.gifts) ? vv.gifts.map(mapGift) : [],
                        };
                      })
                    : [{ id: Number(b?.id) || 0, gifts: legacyGifts }];
                return {
                  _k: nextBoxKey(),
                  id: Number(b?.id) || 0,
                  name: String(b?.name ?? ""),
                  icon: String(b?.icon ?? ""),
                  blind_price: Number(b?.blind_price) || 0,
                  gifts: legacyGifts,
                  variants,
                };
              })
            : [],
          blind_box_profit_ids: Array.isArray(data.blind_box_profit_ids)
            ? data.blind_box_profit_ids
            : [],
          synthesis_activities: Array.isArray(data.synthesis_activities)
            ? data.synthesis_activities
            : [],
          recommended_anchors: Array.isArray(data.recommended_anchors)
            ? data.recommended_anchors
            : [],
          real_activity_url: typeof data.real_activity_url === "string" ? data.real_activity_url : "",
          first_screen_notice: {
            enabled: data.first_screen_notice?.enabled === true,
            title: String(data.first_screen_notice?.title ?? ""),
            content: String(data.first_screen_notice?.content ?? ""),
            revision: Math.max(0, Math.floor(Number(data.first_screen_notice?.revision) || 0)),
          },
          announcement: typeof data.announcement === "string" ? data.announcement : "",
          vote: {
            visible: data.vote?.visible === true,
            enabled: data.vote?.enabled === true,
            title: String(data.vote?.title ?? ""),
            description: String(data.vote?.description ?? ""),
            yesText: String(data.vote?.yesText ?? "") || "赞成",
            noText: String(data.vote?.noText ?? "") || "反对",
          },
          faq: Array.isArray(data.faq)
            ? data.faq.map((f: any) => ({ q: String(f?.q ?? ""), a: String(f?.a ?? "") }))
            : [],
          anchor_activity_materials: Array.isArray(data.anchor_activity_materials)
            ? data.anchor_activity_materials.map((m: Record<string, unknown>) => ({ name: String(m?.name ?? ""), url: String(m?.url ?? "") }))
            : [],
          wechat_qr_url: typeof data.wechat_qr_url === "string" ? data.wechat_qr_url : "",
          official_entry_styles: Array.isArray(data.official_entry_styles)
            ? data.official_entry_styles.map((s: unknown, i: number): OfficialEntryItemData => {
                const o = (s ?? {}) as Record<string, unknown>;
                return {
                  id: String(o.id ?? "").trim() || `style_${i}`,
                  name: String(o.name ?? ""),
                  video: String(o.video ?? ""),
                  json: String(o.json ?? ""),
                };
              })
            : [],
          red_pocket_gifts: Array.isArray(data.red_pocket_gifts)
            ? data.red_pocket_gifts.map((g: unknown): RedPocketGiftItemData => {
                const o = (g ?? {}) as Record<string, unknown>;
                return { id: Number(o.id) || 0, name: String(o.name ?? "") };
              })
            : [],
          simulator_activities: simActs.map((a: any) => ({
                id: String(a.id ?? ""),
                title: String(a.title ?? ""),
                entryImage: String(a.entryImage ?? ""),
                urlTemplate: String(a.urlTemplate ?? ""),
                enabled: a.enabled !== false,
                category: a.category === "blindbox" ? "blindbox" : "workshop",
                homeVisible: a.homeVisible === true,
              }))
        };
        setConfig(normalized);
        savedConfigRef.current = normalized;
        // 礼物目录异步填充（不阻塞首屏渲染）：名称/图标用于盲盒搜索，单价用于礼物明细自动填价。
        void (async () => {
          try {
            const catalogRes = await catalogPromise;
            if (!catalogRes) return;
            const catalogData = await catalogRes.json();
            if (catalogData.code === 0 && catalogData.data?.gifts) {
              const catalog: Record<number, { name: string; img: string }> = catalogData.data.gifts;
              setGiftCatalog(catalog);
              // 礼物单价映射（分 → 电池）：compact 模式由服务端算好；旧版服务端回退到完整 list 自行计算
              let priceMap: Record<number, number> = catalogData.data.prices ?? {};
              if (!catalogData.data.prices) {
                priceMap = {};
                for (const g of Array.isArray(catalogData.data.list) ? catalogData.data.list : []) {
                  if (g?.id && g?.coin_type === "gold" && g?.price) priceMap[Number(g.id)] = Math.round(Number(g.price) / 100);
                }
              }
              setGiftPriceCatalog(priceMap);
              // 自动填充名称为空的盲盒
              let modified = false;
              const boxes = normalized.blind_boxes.map((b) => {
                if (b.id > 0 && !b.name && catalog[b.id]?.name) {
                  modified = true;
                  return { ...b, name: catalog[b.id].name };
                }
                return b;
              });
              if (modified) {
                normalized.blind_boxes = boxes;
                setConfig({ ...normalized });
              }
            }
          } catch { /* ignore */ }
        })();
      } else if (configData.code === 403) {
        try { localStorage.removeItem("bili_live_admin_sid"); } catch { /* ignore */ }
        setAdminLoggedIn(false);
        setChecking(false);
        return;
      }
    } catch (err) {
      console.error("[admin] loadData error:", err);
      setLoadError(true);
    }
  }, []);

  /** 按需加载完整用户列表：快速模式，不逐用户扫描目录 / 判断主播状态 */
  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const sid = typeof window !== "undefined" ? localStorage.getItem("bili_live_sid") : null;
      const deviceToken = typeof window !== "undefined"
        ? (localStorage.getItem("bili_live_device_token") ?? localStorage.getItem("bili_live_user_token") ?? "")
        : "";
      const params = new URLSearchParams({ fast: "1" });
      if (sid) params.set("_sid", sid);
      if (deviceToken) params.set("_device_token", deviceToken);
      const res = await adminFetch(serverApiUrl(`/api/admin/users?${params.toString()}`));
      const data = await res.json();
      if (data.code === 403) {
        try { localStorage.removeItem("bili_live_admin_sid"); } catch { /* ignore */ }
        setAdminLoggedIn(false);
        setChecking(false);
        return;
      }
      if (data.code !== 0) {
        alert(data.message || "加载用户列表失败");
        return;
      }

      let finalUsers: User[] = data.data?.users ?? [];
      try {
        const platform = await getPlatform();
        if (platform.isNative) {
          const state = await platform.getSessionState();
          const localSessions = state.sessions;
          const localCurrentSid = state.currentSid;
          finalUsers = finalUsers.map((u) => {
            const local = localSessions.find((s) => s.mid === u.mid);
            if (!local) return { ...u, isLocal: false, isCurrent: false };
            // 本机 = 在本机登录、有 B站 登录凭证、可从 B站更新数据的账号。
            // 服务器收集账号（source=server）本机无其登录凭证，仅可查看，不算本机。
            const isLocal = local.source !== "server";
            return {
              ...u,
              sid: local.sid ?? u.sid,
              face: local.face ?? u.face,
              uname: local.uname ?? u.uname,
              isLocal,
              isCurrent: local.sid === localCurrentSid,
            };
          });
          // 追加本地有而服务器没有的用户（Tauri 登录不经过服务器，users-list.json 可能无记录）
          for (const local of localSessions) {
            if (!finalUsers.some((u) => u.mid === local.mid)) {
              finalUsers.push({
                sid: local.sid,
                mid: local.mid,
                uname: local.uname,
                face: local.face ?? "",
                source: local.source ?? "qr",
                createdAt: local.createdAt ?? "",
                updatedAt: local.updatedAt ?? "",
                lastUpload: undefined,
                isCurrent: local.sid === localCurrentSid,
                isLocal: local.source !== "server",
              });
            }
          }
          // 本机账号置顶，其余按更新时间倒序
          finalUsers.sort((a, b) => {
            if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
            return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
          });
        }
      } catch { /* 非原生环境忽略 */ }

      setUsers(finalUsers);
      setUsersLoaded(true);
      setUserVisible(50);
    } catch (err) {
      console.error("[admin] loadUsers error:", err);
      alert("加载用户列表失败，请检查网络后重试");
    } finally {
      setUsersLoading(false);
    }
  }, []);

  useEffect(() => {
    if (adminLoggedIn) loadData();
  }, [adminLoggedIn, loadData]);

  // 服务器收集账号无本地头像，用 B站公开信息接口按 UID 补齐头像（已尝试过的 mid 不再重复请求）
  const avatarAttempted = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!adminLoggedIn || users.length === 0) return;
    // 只给当前可见（前 userVisible 条）的用户补头像，避免上万用户时发起成百上千个外部请求
    const visibleUsers = users.slice(0, Math.max(50, userVisible));
    const missing = visibleUsers.filter((u) => !u.face && u.mid && !avatarAttempted.current.has(u.mid));
    if (missing.length === 0) return;
    missing.forEach((u) => avatarAttempted.current.add(u.mid));
    let cancelled = false;
    (async () => {
      try {
        const batchSize = 20;
        const faces: Record<number, string> = {};
        for (let i = 0; i < missing.length; i += batchSize) {
          const batch = missing.slice(i, i + batchSize).map((u) => u.mid);
          const res = await dataFetch(`/api/tools/user-info?uids=${batch.join(",")}`, { cache: "no-store" });
          const data = await res.json();
          if (data.code === 0 && data.data) {
            for (const [midStr, info] of Object.entries(data.data as Record<string, { face?: string }>)) {
              const mid = Number(midStr);
              if (info?.face) faces[mid] = info.face;
            }
          }
        }
        if (!cancelled && Object.keys(faces).length > 0) {
          setUsers((prev) => prev.map((u) => (faces[u.mid] ? { ...u, face: faces[u.mid] } : u)));
        }
      } catch { /* 头像补齐失败不影响列表 */ }
    })();
    return () => { cancelled = true; };
  }, [adminLoggedIn, users, userVisible]);

  // 加载抽奖记录 + 当前概率配置（管理后台左下角抽奖模块）
  useEffect(() => {
    if (!adminLoggedIn) return;
    (async () => {
      try {
        const res = await adminFetch(serverApiUrl("/api/admin/lottery"));
        const data = await res.json();
        if (data.code === 0 && Array.isArray(data.data?.records)) {
          setLotteryRecords(data.data.records);
        }
        if (data.code === 0 && data.data?.config?.oddsDenom) {
          setLotteryOddsDenom(data.data.config.oddsDenom);
          setLotteryDenomInput(String(data.data.config.oddsDenom));
        }
        if (data.code === 0 && data.data?.config?.mode) {
          setLotteryMode(data.data.config.mode);
        }
      } catch { /* 抽奖记录加载失败不影响其他模块 */ }
      try {
        const res = await adminFetch(serverApiUrl("/api/admin/switch"));
        const data = await res.json();
        if (data.code === 0) {
          setGlobalSwitchDisabled(data.data?.disabled === true);
          setWebSwitchDisabled(data.data?.webDisabled === true);
        }
      } catch { /* 全局开关读取失败不影响其他模块 */ }
    })();
  }, [adminLoggedIn]);

  /** 加载备用药活动配置 + 抽奖记录 */
  const loadMicroLight = useCallback(async () => {
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/micro-light"));
      const data = await res.json();
      if (data.code === 0 && data.data?.config) {
        setMicroLight(data.data.config as MicroLightConfigData);
        setMicroLightDraws(Array.isArray(data.data.draws) ? (data.data.draws as MicroLightDrawData[]) : []);
      }
    } catch {
      /* 备用药配置加载失败不影响其他模块 */
    }
  }, []);

  useEffect(() => {
    if (!adminLoggedIn) return;
    // 延后一帧执行：避免在 effect 内同步触发 setState 的级联渲染告警
    const timer = window.setTimeout(() => void loadMicroLight(), 0);
    return () => window.clearTimeout(timer);
  }, [adminLoggedIn, loadMicroLight]);

  /** 加载「发医药费」微信群配置 */
  const loadMedicalFeeGroups = useCallback(async () => {
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/medical-fee"));
      const data = await res.json();
      if (data.code === 0) {
        setFeeGroups(Array.isArray(data.data?.groups) ? (data.data.groups as FeeGroupData[]) : []);
      }
    } catch {
      /* 加载失败不影响其他模块 */
    }
  }, []);

  useEffect(() => {
    if (!adminLoggedIn) return;
    const timer = window.setTimeout(() => void loadMedicalFeeGroups(), 0);
    return () => window.clearTimeout(timer);
  }, [adminLoggedIn, loadMedicalFeeGroups]);

  /** 保存「发医药费」微信群配置 */
  const saveMedicalFeeGroups = async () => {
    if (!feeGroups) return;
    setFeeGroupsSaved(false);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/medical-fee"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groups: feeGroups }),
      });
      const data = await res.json();
      if (data.code === 0) {
        setFeeGroupsSaved(true);
        setTimeout(() => setFeeGroupsSaved(false), 2000);
        void loadMedicalFeeGroups();
      } else {
        alert(data.message || "保存失败");
      }
    } catch {
      alert("网络错误，保存失败");
    }
  };

  /** 上传微信群截图：复用素材分片上传，成功后回填图片链接；群名为空时使用文件名 */
  const uploadFeeGroupImage = async (index: number, file: File) => {
    setFeeGroupUploading(index);
    try {
      const url = await uploadImageToServer(file, () => {});
      // 去掉扩展名作为群名（仅当群名还是空的，避免覆盖已手动修改的名称）
      const fileName = file.name.replace(/\.[^.]+$/, "").trim();
      setFeeGroups((prev) =>
        prev
          ? prev.map((g, i) =>
              i === index ? { ...g, image: url, name: g.name.trim() ? g.name : fileName } : g,
            )
          : prev,
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : "上传失败");
    } finally {
      setFeeGroupUploading(null);
    }
  };

  /** 添加一个微信群（id 留空，保存时由服务端生成） */
  const addMedicalFeeGroup = () => {
    setFeeGroups((prev) => [...(prev ?? []), { id: "", name: "", image: "", memberCount: 0 }]);
  };

  /** 手动刷新抽奖记录：按钮点击缩放 + 加载时图标旋转 */
  const refreshMicroLightDraws = useCallback(async () => {
    setMicroLightRefreshing(true);
    const started = performance.now();
    try {
      await loadMicroLight();
      // 保证「刷新中」动画至少可见 500ms，避免接口过快时用户看不到反馈
      const remain = 500 - (performance.now() - started);
      if (remain > 0) await new Promise((resolve) => setTimeout(resolve, remain));
    } finally {
      setMicroLightRefreshing(false);
    }
  }, [loadMicroLight]);

  /** 保存备用药活动配置（奖品 / 开关 / 参数 / 微光天使） */
  const saveMicroLight = async () => {
    if (!microLight) return;
    setMicroLightSaved(false);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/micro-light"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(microLight),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.config) {
        setMicroLight(data.data.config as MicroLightConfigData);
        setMicroLightSaved(true);
        setTimeout(() => setMicroLightSaved(false), 2000);
      } else {
        alert(data.message || "保存失败");
      }
    } catch {
      alert("网络错误，保存失败");
    }
  };

  /** 更新备用药某条抽奖记录的结算状态；reset 表示撤销该次抽奖（回到未抽奖状态） */
  const updateMicroLightStatus = async (id: string, status: MicroLightDrawData["status"] | "reset") => {
    setMicroLightStatusSaving(id);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/micro-light/status"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status }),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.reset) {
        // 重抽：抽奖记录被移除，该 PK 回到未抽奖状态
        setMicroLightDraws((list) => list.filter((d) => d.id !== id));
      } else if (data.code === 0 && data.data?.draw) {
        const next = data.data.draw as MicroLightDrawData;
        setMicroLightDraws((list) => list.map((d) => (d.id === next.id ? next : d)));
      } else {
        alert(data.message || "操作失败");
      }
    } catch {
      alert("网络错误，操作失败");
    } finally {
      setMicroLightStatusSaving(null);
    }
  };

  /** 更新某个奖品的字段 */
  const updateMicroLightPrize = (index: number, patch: Partial<MicroLightPrizeData>) => {
    if (!microLight) return;
    const prizes = microLight.prizes.map((p, i) => (i === index ? { ...p, ...patch } : p));
    setMicroLight({ ...microLight, prizes });
  };

  /** 添加微光天使（按 UID 查询昵称/头像） */
  const addMicroLightSponsor = async () => {
    if (!microLight || !microLightSponsorUid.trim()) return;
    const uid = Number(microLightSponsorUid.trim());
    if (!uid || uid <= 0) { alert("请输入正确的UID"); return; }
    if (microLight.sponsors.some((s) => s.uid === uid)) { alert("该用户已在列表中"); return; }
    setMicroLightSponsorQuerying(true);
    try {
      let uname = "";
      let face = "";
      // 优先按直播主播信息获取；普通用户（无直播间）回退到通用用户信息接口
      try {
        const res = await dataFetch(`/api/tools/streamer-info?uid=${uid}`, { cache: "no-store" });
        const data = await res.json();
        if (data.code === 0 && data.data?.uname) {
          uname = String(data.data.uname);
          face = String(data.data.face ?? "");
        }
      } catch { /* 回退到通用接口 */ }
      if (!uname) {
        const res = await dataFetch(`/api/tools/user-info?uids=${uid}`, { cache: "no-store" });
        const data = await res.json();
        const info = data?.data?.[String(uid)] as { name?: string; face?: string } | undefined;
        if (info?.name) {
          uname = info.name;
          face = info.face ?? "";
        }
      }
      if (!uname) {
        alert("未查询到该用户信息，请确认 UID 是否正确");
        return;
      }
      setMicroLight({
        ...microLight,
        sponsors: [...microLight.sponsors, { uid, uname, face: face ? fixImageUrl(face) : "", note: "" }],
      });
      setMicroLightSponsorUid("");
    } catch {
      alert("查询用户信息失败");
    } finally {
      setMicroLightSponsorQuerying(false);
    }
  };

  /** 保存抽奖概率（格式 "1/n"，n≥2 整数），改后所有平台立即生效 */
  const saveLotteryConfig = async () => {
    const denom = Math.floor(Number(lotteryDenomInput));
    if (!Number.isInteger(denom) || denom < 2) {
      window.alert("概率分母必须是大于等于 2 的整数（格式 1/n）");
      return;
    }
    setLotterySavingConfig(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/lottery/config"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oddsDenom: denom }),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.config?.oddsDenom) {
        setLotteryOddsDenom(data.data.config.oddsDenom);
        setLotteryDenomInput(String(data.data.config.oddsDenom));
      } else {
        window.alert(data.message || "保存失败");
      }
    } catch {
      window.alert("网络错误，保存失败");
    } finally {
      setLotterySavingConfig(false);
    }
  };

  /** 抽奖状态三态点击循环：全部开放 → 已暂停 → 仅主播 → 全部开放 */
  const LOTTERY_MODE_CYCLE: Array<"all" | "paused" | "anchor"> = ["all", "paused", "anchor"];
  const cycleLotteryMode = async () => {
    const next = LOTTERY_MODE_CYCLE[(LOTTERY_MODE_CYCLE.indexOf(lotteryMode) + 1) % LOTTERY_MODE_CYCLE.length];
    setLotteryToggling(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/lottery/config"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next }),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.config?.mode) {
        setLotteryMode(data.data.config.mode);
      } else {
        window.alert(data.message || "操作失败");
      }
    } catch {
      window.alert("网络错误，操作失败");
    } finally {
      setLotteryToggling(false);
    }
  };

  // ===== 活动抽奖（主播页「其他」tab）=====
  /** 把服务器返回的活动配置同步到表单（syncParams=false 时保留正在编辑的标题/奖品/门槛） */
  const applyActivityConfig = useCallback((cfg: ActivityLotteryConfigData, syncParams = false) => {
    setActivityLottery(cfg);
    if (syncParams) {
      setActivityTitleInput(cfg.title);
      setActivityPrizeInput(cfg.prize);
      setActivityMinRevenueInput(String(cfg.minRevenue));
    }
    setActivityWinnerInput(cfg.winners.map((w) => w.uid).join(", "));
  }, []);

  const loadActivityLottery = useCallback(async () => {
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/activity-lottery"));
      const data = await res.json();
      if (data.code === 0 && data.data?.config) {
        applyActivityConfig(data.data.config as ActivityLotteryConfigData, true);
      }
    } catch {
      /* 活动抽奖加载失败不影响其他模块 */
    }
  }, [applyActivityConfig]);

  useEffect(() => {
    if (!adminLoggedIn) return;
    const timer = window.setTimeout(() => void loadActivityLottery(), 0);
    return () => window.clearTimeout(timer);
  }, [adminLoggedIn, loadActivityLottery]);

  /** 提示"已保存"1.5秒 */
  const flashActivitySaved = () => {
    setActivitySaved(true);
    window.setTimeout(() => setActivitySaved(false), 1500);
  };

  /** 保存抽奖标题 / 奖品名称 / 近30天流水门槛 */
  const saveActivityParams = async () => {
    const minRevenue = Math.floor(Number(activityMinRevenueInput || "0"));
    if (!Number.isFinite(minRevenue) || minRevenue < 0) {
      window.alert("流水门槛必须是不小于 0 的整数（单位：电池）");
      return;
    }
    setActivitySaving(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/activity-lottery"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: activityTitleInput,
          prize: activityPrizeInput,
          minRevenue,
        }),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.config) {
        applyActivityConfig(data.data.config as ActivityLotteryConfigData, true);
        flashActivitySaved();
      } else {
        window.alert(data.message || "保存失败");
      }
    } catch {
      window.alert("网络错误，保存失败");
    } finally {
      setActivitySaving(false);
    }
  };

  /** 开始新一期（清空参与名单与中奖结果）/ 截止收集 */
  const changeActivityStatus = async (action: "start" | "stop") => {
    if (action === "start") {
      const count = activityLottery?.participants.length ?? 0;
      if (count > 0 && !window.confirm(`开始新一期会清空当前 ${count} 位参与者和中奖结果，确定开始？`)) {
        return;
      }
    }
    setActivityStatusBusy(true);
    try {
      // 开始新一期时同时把当前表单里的标题/奖品/门槛一并保存，避免忘记先点「保存参数」
      const body: Record<string, unknown> = { action };
      if (action === "start") {
        const minRevenue = Math.floor(Number(activityMinRevenueInput || "0"));
        body.title = activityTitleInput;
        body.prize = activityPrizeInput;
        body.minRevenue = Number.isFinite(minRevenue) && minRevenue >= 0 ? minRevenue : 0;
      }
      const res = await adminFetch(serverApiUrl("/api/admin/activity-lottery"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.config) {
        applyActivityConfig(data.data.config as ActivityLotteryConfigData, action === "start");
      } else {
        window.alert(data.message || "操作失败");
      }
    } catch {
      window.alert("网络错误，操作失败");
    } finally {
      setActivityStatusBusy(false);
    }
  };

  /** 保存中奖用户 UID（外部开奖后录入） */
  const saveActivityWinners = async () => {
    const uids = Array.from(
      new Set((activityWinnerInput.match(/\d+/g) ?? []).map(Number).filter((n) => n > 0)),
    );
    setActivitySaving(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/activity-lottery"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ winners: uids }),
      });
      const data = await res.json();
      if (data.code === 0 && data.data?.config) {
        applyActivityConfig(data.data.config as ActivityLotteryConfigData);
        flashActivitySaved();
      } else {
        window.alert(data.message || "保存失败");
      }
    } catch {
      window.alert("网络错误，保存失败");
    } finally {
      setActivitySaving(false);
    }
  };

  /** 一键复制所有参与用户 UID（每行一个） */
  const copyActivityUids = async () => {
    const uids = (activityLottery?.participants ?? []).map((p) => p.uid).join("\n");
    if (!uids) {
      window.alert("暂无参与用户");
      return;
    }
    let ok = false;
    try {
      await navigator.clipboard.writeText(uids);
      ok = true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = uids;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      window.alert("复制失败，请手动复制");
      return;
    }
    setActivityCopied(true);
    window.setTimeout(() => setActivityCopied(false), 1600);
  };

  // ===== 帮助页「赞助作者」名单 =====
  const loadSupportSponsors = useCallback(async () => {
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/sponsors"));
      const data = await res.json();
      if (data.code === 0 && Array.isArray(data.data?.sponsors)) {
        const list = data.data.sponsors as Array<{ uid: number; amount: number; uname?: string }>;
        setSupportSponsors(list);
        // 昵称赞助者（uid=0）回填到可编辑条目；没有则保持默认昵称、清空金额
        const anon = list.find((s) => s.uid === 0);
        setSupportAnonName(anon?.uname || "匿名赞助者");
        setSupportAnonAmount(anon ? String(anon.amount) : "");
      }
    } catch {
      /* 赞助名单加载失败不影响其他模块 */
    }
  }, []);

  useEffect(() => {
    if (!adminLoggedIn) return;
    const timer = window.setTimeout(() => void loadSupportSponsors(), 0);
    return () => window.clearTimeout(timer);
  }, [adminLoggedIn, loadSupportSponsors]);

  /** 添加/覆盖赞助金额 */
  const addSupportSponsor = async () => {
    const uid = Math.floor(Number(supportSponsorUid.trim()));
    const amount = Number(supportSponsorAmount.trim());
    if (!Number.isInteger(uid) || uid <= 0) {
      window.alert("UID 必须是正整数");
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      window.alert("打赏金额必须大于 0");
      return;
    }
    setSupportSponsorBusy(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/sponsors"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", uid, amount }),
      });
      const data = await res.json();
      if (data.code === 0 && Array.isArray(data.data?.sponsors)) {
        setSupportSponsors(data.data.sponsors as Array<{ uid: number; amount: number }>);
        setSupportSponsorUid("");
        setSupportSponsorAmount("");
        setSupportSponsorSaved(true);
        window.setTimeout(() => setSupportSponsorSaved(false), 1500);
      } else {
        window.alert(data.message || "添加失败");
      }
    } catch {
      window.alert("网络错误，添加失败");
    } finally {
      setSupportSponsorBusy(false);
    }
  };

  /** 保存昵称赞助者（不填 UID，唯一一条；帮助页名单最下方、头像固定爱心 emoji） */
  const saveSupportAnonSponsor = async () => {
    const amount = Number(supportAnonAmount.trim());
    if (!Number.isFinite(amount) || amount <= 0) {
      window.alert("打赏金额必须大于 0");
      return;
    }
    setSupportSponsorBusy(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/sponsors"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add",
          uname: supportAnonName.trim() || "匿名赞助者",
          amount,
        }),
      });
      const data = await res.json();
      if (data.code === 0 && Array.isArray(data.data?.sponsors)) {
        setSupportSponsors(data.data.sponsors as Array<{ uid: number; amount: number; uname?: string }>);
        setSupportAnonSaved(true);
        window.setTimeout(() => setSupportAnonSaved(false), 1500);
      } else {
        window.alert(data.message || "保存失败");
      }
    } catch {
      window.alert("网络错误，保存失败");
    } finally {
      setSupportSponsorBusy(false);
    }
  };

  /** 删除某位赞助者 */
  const removeSupportSponsor = async (uid: number) => {
    const who = uid === 0 ? "昵称赞助者" : `UID ${uid}`;
    if (!window.confirm(`确定从赞助名单中移除 ${who}？`)) return;
    setSupportSponsorBusy(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/sponsors"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", uid }),
      });
      const data = await res.json();
      if (data.code === 0 && Array.isArray(data.data?.sponsors)) {
        setSupportSponsors(data.data.sponsors as Array<{ uid: number; amount: number }>);
      } else {
        window.alert(data.message || "删除失败");
      }
    } catch {
      window.alert("网络错误，删除失败");
    } finally {
      setSupportSponsorBusy(false);
    }
  };

  /**
   * 切换全局访问开关（kill switch）：
   * disabled=true 时切断所有客户端对 /api/* 的访问（放行 /api/admin/*），用于出 BUG 时紧急止损。
   */
  const toggleGlobalSwitch = async (disabled: boolean) => {
    setGlobalSwitchToggling(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/switch"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disabled }),
      });
      const data = await res.json();
      if (data.code === 0) {
        setGlobalSwitchDisabled(data.data?.disabled === true);
      } else {
        window.alert(data.message || "操作失败");
      }
    } catch {
      window.alert("网络错误，操作失败");
    } finally {
      setGlobalSwitchToggling(false);
    }
  };

  /**
   * 切换网页端开关：webDisabled=true 时浏览器打开网页端只显示「请下载客户端」提示页。
   * 客户端加载本地页面，不经过服务器文档请求，因此不受影响。
   */
  const toggleWebSwitch = async (webDisabled: boolean) => {
    setWebSwitchToggling(true);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/switch"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webDisabled }),
      });
      const data = await res.json();
      if (data.code === 0) {
        setWebSwitchDisabled(data.data?.webDisabled === true);
        if (data.data?.disabled === true) setGlobalSwitchDisabled(true);
      } else {
        window.alert(data.message || "操作失败");
      }
    } catch {
      window.alert("网络错误，操作失败");
    } finally {
      setWebSwitchToggling(false);
    }
  };

  /**
   * 按 UID 查询主播信息：并行请求两个公开接口并整合去重。
   * - GET /api/medical/room-id?mid=<uid>   → roomid + roomStatus（0=无房 / 1=有房，即"是否为主播"的依据）
   * - GET /api/tools/streamer-info?uid=<uid> → 昵称/头像/房间号/开播状态/标题
   * 房间号两边都有，去重只展示一个；两个都失败才报错，单边失败用另一边结果兜底。
   */
  const queryAnchorInfo = async () => {
    const uid = Number(anchorUid.trim());
    if (!uid || uid <= 0) {
      setAnchorError("请输入正确的 UID");
      setAnchorResult(null);
      return;
    }
    setAnchorQuerying(true);
    setAnchorError("");
    setAnchorResult(null);
    try {
      const [roomRes, infoRes] = await Promise.all([
        adminFetch(serverApiUrl(`/api/medical/room-id?mid=${uid}`), { cache: "no-store" }),
        adminFetch(serverApiUrl(`/api/tools/streamer-info?uid=${uid}`), { cache: "no-store" }),
      ]);
      const [roomData, infoData] = await Promise.all([roomRes.json(), infoRes.json()]);
      const roomOk = roomData.code === 0;
      const infoOk = infoData.code === 0;
      if (!roomOk && !infoOk) {
        setAnchorError(roomData.message || infoData.message || "查询失败");
        return;
      }
      setAnchorResult({
        uid: infoOk ? infoData.data?.uid ?? uid : uid,
        uname: infoOk ? infoData.data?.uname ?? "" : "",
        face: infoOk ? infoData.data?.face ?? "" : "",
        // 去重：优先用昵称接口的 room_id，缺失时回落到直播间状态接口的 roomid
        roomId: (infoOk ? infoData.data?.room_id : 0) || (roomOk ? roomData.data?.roomid : 0) || 0,
        roomStatus: roomOk ? roomData.data?.roomStatus ?? 0 : null,
        live_status: infoOk ? infoData.data?.live_status ?? 0 : 0,
        title: infoOk ? infoData.data?.title ?? "" : "",
      });
    } catch {
      setAnchorError("网络错误，查询失败");
    } finally {
      setAnchorQuerying(false);
    }
  };

  /** 标记中奖用户奖品已发放（避免重复发放） */
  const grantLotteryReward = async (mid: number) => {
    setLotteryGrantingMid(mid);
    try {
      const res = await adminFetch(serverApiUrl("/api/admin/lottery/grant"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mid }),
      });
      const data = await res.json();
      if (data.code === 0) {
        setLotteryRecords((prev) => prev.map((r) => (r.mid === mid ? { ...r, rewardGranted: true } : r)));
      } else {
        window.alert(data.message || "标记失败");
      }
    } catch {
      window.alert("网络错误，标记失败");
    } finally {
      setLotteryGrantingMid(null);
    }
  };

  const handleLogin = async () => {
    setLoginLoading(true);
    setLoginError("");
    try {
      const data = (await serverPost<{ code: number; message?: string; sid?: string }>(
        "/api/admin/login",
        { password: loginForm.password },
      )) as any;
      if (data?.code === 0) {
        if (data.sid) {
          try { localStorage.setItem("bili_live_admin_sid", data.sid); } catch { /* ignore */ }
        }
        setAdminLoggedIn(true);
      } else {
        setLoginError(data?.message || "登录失败");
      }
    } catch {
      setLoginError("网络错误");
    }
    setLoginLoading(false);
  };

  const handleImpersonate = async (user: User) => {
    try {
      // Tauri 本地模式：凭证只存本机，直接切换本地会话 currentSid
      const platform = await getPlatform();
      if (platform.isNative) {
        const state = await platform.getSessionState();
        // 优先用传入 sid；若该 sid 非本机会话，则尝试按 mid 匹配本机会话
        let targetSid: string | null = user.sid;
        if (!targetSid || !state.sessions.some((s) => s.sid === targetSid)) {
          targetSid = state.sessions.find((s) => s.mid === user.mid)?.sid ?? null;
        }
        if (!targetSid) {
          // 无本机会话（纯服务器收集账号）：本地无凭证，无法切换，直接返回（不弹提示）
          return;
        }
        const { clientSwitch } = await import("@/lib/auth/client-auth");
        const res = await clientSwitch(platform, targetSid);
        if (res.code !== 0) {
          alert("切换失败: " + (res.message || "未知错误"));
          return;
        }
        // 同步 localStorage sid（供首页快速识别当前账号）
        localStorage.setItem("bili_live_sid", targetSid);
        setUsers((prev) => prev.map((u) => ({ ...u, isCurrent: u.mid === user.mid })));
        console.log("[admin] impersonate: local session switched, sid=", targetSid!.slice(0, 8) + "...");
        return;
      }

      const res = await adminFetch(serverApiUrl("/api/admin/impersonate"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sid: user.sid }),
      });
      const data = await res.json();
      console.log("[admin] impersonate response: code=", data.code, "userToken=", data.data?.userToken?.slice(0, 8) + "...");
      if (data.code !== 0) {
        alert("切换失败: " + (data.message || "未知错误"));
        return;
      }
      if (user.sid) localStorage.setItem("bili_live_sid", user.sid);
      // 注意：不更新 userToken/deviceToken，保持设备标识稳定
      setUsers((prev) => prev.map((u) => ({ ...u, isCurrent: u.mid === user.mid })));
      console.log("[admin] impersonate: localStorage updated, sid=", user.sid?.slice(0, 8) + "...");
    } catch (err) {
      console.error("[admin] impersonate error:", err);
      alert("切换失败: " + (err instanceof Error ? err.message : "网络错误"));
    }
  };

  /**
   * 从自建服务器加载某账号数据并切换过去（用于"纯服务器收集、本机无 B站 凭证"的账号）。
   * 流程：拉取服务器数据 → 保存到本地 uid_<mid> → 创建/切换本机会话(source=server) → 返回首页。
   * 期间显示与首次登录一致的加载遮罩（无法使用月度数据进度条，故为不确定进度条）。
   */
  const loadRemoteAndSwitch = async (user: User) => {
    const platform = await getPlatform();

    // Web 端：浏览器没有文件系统，数据全部由服务器路由按「当前会话」返回。
    // 因此不需要（也无法）把用户数据落盘，只要让服务器把当前会话切到该账号即可：
    //   - 该账号已有服务器会话 → 直接切换；
    //   - 没有会话（纯服务器收集账号）→ 服务器按 mid 建立一个只读的 server 会话。
    if (!platform.isNative) {
      setServerLoading(true);
      try {
        const res = await adminFetch(serverApiUrl("/api/admin/impersonate"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sid: user.sid || undefined, mid: user.mid, uname: user.uname, face: user.face }),
        });
        const data = await res.json();
        if (data.code !== 0) {
          alert("加载失败: " + (data.message || "未知错误"));
          return;
        }
        if (data.data?.sid) {
          try { localStorage.setItem("bili_live_sid", data.data.sid); } catch { /* ignore */ }
        }
        setUsers((prev) => prev.map((u) => ({ ...u, isCurrent: u.mid === user.mid })));
        window.location.href = pageUrl("/");
      } catch (err) {
        alert("加载失败: " + (err instanceof Error ? err.message : "网络错误"));
      } finally {
        setServerLoading(false);
      }
      return;
    }

    setServerLoading(true);
    try {
      // 先从服务器拉取该用户的数据文件
      const res = await adminFetch(serverApiUrl(`/api/upload?mid=${user.mid}&uname=${encodeURIComponent(user.uname)}`));
      const data = await res.json();
      if (data.code !== 0) {
        alert("加载失败: " + (data.message || "未知错误"));
        return;
      }
      const files = data.data?.files ?? {};
      const fileNames = Object.keys(files);
      if (fileNames.length === 0) {
        alert("该用户暂无上传数据");
        return;
      }
      // 保存数据文件到本地 uid_<mid>（与本地数据存储结构一致）
      const dir = `${await platform.getDataDir()}/uid_${user.mid}`;
      await platform.mkdir(dir);
      for (const name of fileNames) {
        await platform.writeFile(`${dir}/${name}`, files[name]);
      }
      // 一并保存全局盲盒信息（名称/单价/爆出礼物对照表），供盲盒/合成页正确显示。
      // 盲盒信息全局共享、非按用户存放，服务器账号无 B站 Cookie 无法自行获取，必须随切换拉取。
      if (data.data?.blindboxInfo && typeof data.data.blindboxInfo === "object") {
        const bbDir = `${await platform.getDataDir()}/blindbox_info`;
        await platform.mkdir(bbDir);
        for (const [id, info] of Object.entries(data.data.blindboxInfo as Record<string, unknown>)) {
          if (!/^\d+$/.test(id)) continue;
          await platform.writeFile(`${bbDir}/${id}.json`, JSON.stringify(info, null, 2));
        }
      }
      // 创建/切换本机会话（source=server，无 B站 Cookie，数据展示依赖上述本地文件）
      const { clientCreateServerSession } = await import("@/lib/auth/client-auth");
      const sess = await clientCreateServerSession(platform, { mid: user.mid, uname: user.uname, face: user.face });
      if (sess.code !== 0 || !sess.data) {
        alert("创建本地会话失败: " + (sess.message || "未知错误"));
        return;
      }
      // 同步 localStorage sid（供首页快速识别当前账号）
      try { localStorage.setItem("bili_live_sid", sess.data.sid); } catch { /* ignore */ }
      setUsers((prev) => prev.map((u) => ({ ...u, isCurrent: u.mid === user.mid })));
      console.log(`[admin] 已从服务器加载 ${user.uname} 的 ${fileNames.length} 个数据文件，切换到该账号`);
      window.location.href = pageUrl("/");
    } catch (err) {
      alert("加载失败: " + (err instanceof Error ? err.message : "网络错误"));
    } finally {
      setServerLoading(false);
    }
  };

  /**
   * 保存单个配置模块：
   * 以“上一次成功保存的整份配置”为基线，只覆盖本模块字段，
   * 这样点击某个卡片的“保存配置”不会把其他卡片里未保存的编辑一起写进服务器。
   */
  const saveSection = async (
    section: string,
    fields: (keyof AdminConfigData)[],
    overrides?: Partial<AdminConfigData>,
  ) => {
    if (!config || !savedConfigRef.current) return;
    const next: AdminConfigData = { ...savedConfigRef.current, ...overrides };
    for (const field of fields) {
      if (overrides && field in overrides) continue;
      (next as unknown as Record<string, unknown>)[field as string] = config[field];
    }
    const res = await adminFetch(serverApiUrl("/api/admin/config"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    const data = await res.json();
    if (data.code === 0) {
      savedConfigRef.current = next;
      setSavedSection(section);
      setTimeout(() => setSavedSection((cur) => (cur === section ? null : cur)), 2000);
      // 覆盖字段（如重新推送时递增的 revision）同步回 UI；普通模块保存不需要改 UI
      if (overrides) {
        setConfig((cur) => (cur ? { ...cur, ...overrides } : cur));
      }
    } else {
      alert(data.message || "保存失败");
    }
  };

  /** 首屏通知：保存时把版本号 +1，已读用户下次冷启动会再次收到 */
  const handleRepublishFirstScreenNotice = async () => {
    if (!config) return;
    const nextNotice = {
      ...config.first_screen_notice,
      revision: (Number(config.first_screen_notice.revision) || 0) + 1,
    };
    await saveSection("first-screen-notice", ["first_screen_notice"], {
      first_screen_notice: nextNotice,
    });
  };

  const updateFirstScreenNotice = (patch: Partial<FirstScreenNoticeData>) => {
    if (!config) return;
    setConfig({
      ...config,
      first_screen_notice: { ...config.first_screen_notice, ...patch },
    });
  };

  /**
   * 分片上传图片到服务器素材端点，返回素材链接：
   * 按 512KB 切片依次提交到服务器追加落盘，最后一片返回素材链接。
   * 分片原因：线上 nginx 对请求体有大小限制（默认 1m，超限返回 413 HTML 页），
   * 整文件 base64 单发会被拦截，切成小片后任意大小的图片都能传。
   * onProgress 回传进度文案（如「上传中 2/5」）。
   */
  const uploadImageToServer = async (file: File, onProgress: (text: string) => void): Promise<string> => {
    const mime = file.type === "image/jpg" ? "image/jpeg" : file.type;
    if (!mime.startsWith("image/")) {
      throw new Error("请选择图片文件（gif 或静态图片）");
    }
    if (file.size === 0) {
      throw new Error("文件内容为空");
    }
    const CHUNK = 512 * 1024; // 每片原始字节；base64 后约 700KB，稳过 nginx 默认 1m 限制
    const total = Math.ceil(file.size / CHUNK);
    // uploadId 仅用字母数字 - _（服务端白名单），时间戳 + 随机数保证不撞名
    const uploadId = `mat${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    let url = "";
    for (let part = 0; part < total; part++) {
      onProgress(total > 1 ? `上传中 ${part + 1}/${total}` : "上传中...");
      const slice = file.slice(part * CHUNK, Math.min((part + 1) * CHUNK, file.size));
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(typeof fr.result === "string" ? fr.result : "");
        fr.onerror = () => reject(new Error("读取文件失败"));
        fr.readAsDataURL(slice);
      });
      // 去掉 data:...;base64, 前缀，只传纯 base64 分片
      const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
      const res = await adminFetch(serverApiUrl("/api/admin/material"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId, part, total, mime, data }),
      });
      type UploadResp = { code?: number; message?: string; data?: { url?: string } };
      let body: UploadResp | null = null;
      try {
        body = (await res.json()) as UploadResp;
      } catch {
        // 服务器返回非 JSON（如网关 413 HTML 错误页）时给出可读提示
        throw new Error(`上传失败：服务器返回异常(${res.status})，请检查网络或服务端请求体大小限制`);
      }
      if (!res.ok || body?.code !== 0) throw new Error(body?.message || `上传失败(${res.status})`);
      if (body?.data?.url) url = body.data.url;
    }
    if (!url) throw new Error("上传失败：服务器未返回链接");
    return url;
  };

  /**
   * 上传本地素材文件：上传成功后回填到该条目的「图片链接」
   * （名称为空时用文件名填充）。注意：回填后仍需点「保存配置」才会写入 admin 配置。
   */
  const uploadMaterialFile = async (idx: number, file: File) => {
    if (!config) return;
    setMaterialUploading({ idx, text: "上传中..." });
    try {
      const url = await uploadImageToServer(file, (text) => setMaterialUploading({ idx, text }));
      const list = [...(config.anchor_activity_materials ?? [])];
      const cur = list[idx];
      if (!cur) return;
      list[idx] = {
        ...cur,
        url,
        name: cur.name.trim() ? cur.name : file.name.replace(/\.[^.]+$/, ""),
      };
      setConfig({ ...config, anchor_activity_materials: list });
    } catch (err) {
      alert(err instanceof Error ? err.message : "素材上传失败");
    } finally {
      setMaterialUploading(null);
    }
  };

  /**
   * 上传帮助页「扫码加入微信群」二维码图片：上传成功后回填到 wechat_qr_url
   * （仍需点「保存配置」才会写入 admin 配置）。
   */
  const uploadWechatQrFile = async (file: File) => {
    if (!config) return;
    setQrUploading("上传中...");
    try {
      const url = await uploadImageToServer(file, setQrUploading);
      setConfig({ ...config, wechat_qr_url: url });
    } catch (err) {
      alert(err instanceof Error ? err.message : "二维码上传失败");
    } finally {
      setQrUploading(null);
    }
  };

  const updateBlindBox = (index: number, field: keyof BlindBoxItem, value: string | number) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    boxes[index] = { ...boxes[index], [field]: field === "id" ? Number(value) : value };
    setConfig({ ...config, blind_boxes: boxes });
  };

  /**
   * 变更盲盒列表并同步各盒子主键（id = 首个非0 variant gift_id）。
   * 主键变化时把两个勾选数组中的旧 id 替换为新 id（清空则移除），
   * 保证「当前活动/盈亏」勾选始终指向正确的盒子。
   */
  const applyBlindBoxes = (boxes: BlindBoxItem[]) => {
    if (!config) return;
    let activity = config.current_activity_blind_box_ids;
    let profit = config.blind_box_profit_ids;
    const synced = boxes.map((box) => {
      const newId = (box.variants ?? []).find((v) => v.id > 0)?.id ?? 0;
      const oldId = box.id;
      if (newId === oldId) return box;
      if (oldId > 0) {
        const remap = (arr: number[]) => {
          const mapped = newId > 0 ? arr.map((x) => (x === oldId ? newId : x)) : arr.filter((x) => x !== oldId);
          return [...new Set(mapped)].filter((x) => x > 0);
        };
        activity = remap(activity);
        profit = remap(profit);
      }
      return { ...box, id: newId };
    });
    setConfig({ ...config, blind_boxes: synced, current_activity_blind_box_ids: activity, blind_box_profit_ids: profit });
  };

  const addBlindBox = () => {
    if (!config) return;
    // 新元素加到列表最上方，方便直接编辑
    const key = nextBoxKey();
    setConfig({
      ...config,
      blind_boxes: [
        { _k: key, id: 0, name: "", icon: "", blind_price: 0, gifts: [], variants: [{ id: 0, gifts: [] }] },
        ...config.blind_boxes,
      ],
    });
    setExpandedBoxKeys((m) => ({ ...m, [key]: true }));
  };

  const removeBlindBox = (index: number) => {
    if (!config) return;
    const removedId = config.blind_boxes[index]?.id;
    setConfig({
      ...config,
      blind_boxes: config.blind_boxes.filter((_, i) => i !== index),
      current_activity_blind_box_ids: removedId
        ? config.current_activity_blind_box_ids.filter((id) => id !== removedId)
        : config.current_activity_blind_box_ids,
      blind_box_profit_ids: removedId
        ? config.blind_box_profit_ids.filter((id) => id !== removedId)
        : config.blind_box_profit_ids,
    });
  };

  // 上移下移盲盒条目（所有盲盒统一参与排序，无固定项）
  const moveBlindBox = (index: number, dir: -1 | 1) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const target = index + dir;
    if (target < 0 || target >= boxes.length) return;
    [boxes[index], boxes[target]] = [boxes[target], boxes[index]];
    setConfig({ ...config, blind_boxes: boxes });
  };

  // 从礼物目录按名称搜索匹配的礼物（最多返回 5 个）
  const searchGiftsByName = (query: string) => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return Object.entries(giftCatalog)
      .filter(([, g]) => g.name.toLowerCase().includes(q))
      .slice(0, 5)
      .map(([id, g]) => ({ id: Number(id), name: g.name, img: g.img }));
  };

  // 选中搜索建议后自动填充盲盒行的 id/name/icon（id 落到首个 variant）
  const selectGiftForBlindBox = (index: number, gift: { id: number; name: string; img: string }) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[index];
    const variants = box.variants?.length ? [...box.variants] : [{ id: 0, gifts: [] }];
    variants[0] = { ...variants[0], id: gift.id };
    boxes[index] = { ...box, name: gift.name, icon: gift.img, variants };
    applyBlindBoxes(boxes);
    setBlindBoxSearchIndex(null);
  };

  // ====== 盲盒单价 / 礼物明细（含过期盲盒） ======
  const updateBlindBoxPrice = (index: number, value: string) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    boxes[index] = { ...boxes[index], blind_price: Number(value) || 0 };
    setConfig({ ...config, blind_boxes: boxes });
  };

  /** 给指定盒子添加一个 gift_id（variant） */
  const addBlindBoxVariant = (boxIdx: number) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[boxIdx];
    boxes[boxIdx] = { ...box, variants: [...(box.variants ?? []), { id: 0, gifts: [] }] };
    applyBlindBoxes(boxes);
  };

  /** 删除指定盒子的一个 gift_id（至少保留一个） */
  const removeBlindBoxVariant = (boxIdx: number, vIdx: number) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[boxIdx];
    const variants = [...(box.variants ?? [])];
    if (variants.length <= 1) return;
    variants.splice(vIdx, 1);
    boxes[boxIdx] = { ...box, variants };
    applyBlindBoxes(boxes);
  };

  /** 更新指定盒子某个 variant 的字段（id 变化时同步盒子主键与勾选数组） */
  const updateBlindBoxVariant = (boxIdx: number, vIdx: number, patch: Partial<BlindBoxVariantData>) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[boxIdx];
    const variants = [...(box.variants ?? [])];
    if (!variants[vIdx]) return;
    variants[vIdx] = { ...variants[vIdx], ...patch };
    boxes[boxIdx] = { ...box, variants };
    applyBlindBoxes(boxes);
  };

  const addBlindBoxGift = (boxIdx: number, vIdx: number) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[boxIdx];
    const variants = [...(box.variants ?? [])];
    if (!variants[vIdx]) return;
    // 新礼物加到明细最下方
    variants[vIdx] = {
      ...variants[vIdx],
      gifts: [...(variants[vIdx].gifts ?? []), { gift_id: 0, gift_name: "", price: 0 }],
    };
    boxes[boxIdx] = { ...box, variants };
    applyBlindBoxes(boxes);
    const key = boxes[boxIdx]._k;
    if (key) setExpandedBoxKeys((m) => ({ ...m, [key]: true }));
  };

  const updateBlindBoxGift = (boxIdx: number, vIdx: number, giftIndex: number, patch: Partial<BlindBoxGiftItemData>) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[boxIdx];
    const variants = [...(box.variants ?? [])];
    const gifts = [...(variants[vIdx]?.gifts ?? [])];
    if (!gifts[giftIndex]) return;
    gifts[giftIndex] = { ...gifts[giftIndex], ...patch };
    variants[vIdx] = { ...variants[vIdx], gifts };
    boxes[boxIdx] = { ...box, variants };
    applyBlindBoxes(boxes);
  };

  const removeBlindBoxGift = (boxIdx: number, vIdx: number, giftIndex: number) => {
    if (!config) return;
    const boxes = [...config.blind_boxes];
    const box = boxes[boxIdx];
    const variants = [...(box.variants ?? [])];
    const gifts = [...(variants[vIdx]?.gifts ?? [])].filter((_, i) => i !== giftIndex);
    variants[vIdx] = { ...variants[vIdx], gifts };
    boxes[boxIdx] = { ...box, variants };
    applyBlindBoxes(boxes);
  };

  // 选中礼物联想建议：填充 gift_id/名称/图标/单价（保留原有的奖励勾选）
  // giftIndex === -1 时用于填写 variant 自身的 gift_id（盒子内 gift_id 搜索）
  const selectGiftForBlindBoxGift = (boxIdx: number, vIdx: number, giftIndex: number, gift: { id: number; name: string; img: string }) => {
    if (giftIndex === -1) {
      updateBlindBoxVariant(boxIdx, vIdx, { id: gift.id });
      setBlindBoxGiftSearch(null);
      return;
    }
    updateBlindBoxGift(boxIdx, vIdx, giftIndex, {
      gift_id: gift.id,
      gift_name: gift.name,
      gift_img: gift.img,
      price: giftPriceCatalog[gift.id] ?? 0,
    });
    setBlindBoxGiftSearch(null);
  };

  // 从B站获取盲盒信息（服务器代读 B站 blindFirstWin/getInfo），自动回填名称/单价/礼物列表
  // 一类盲盒有多个 gift_id：按指定 variant 的 gift_id 获取，只回填该 variant 的礼物列表
  const fetchBlindBoxFromBili = async (boxIdx: number, vIdx: number) => {
    if (!config) return;
    const box = config.blind_boxes[boxIdx];
    const variant = box?.variants?.[vIdx];
    if (!variant || variant.id <= 0) {
      alert("请先填写 gift_id 再从B站获取");
      return;
    }
    setFetchingBoxInfo(`${boxIdx}_${vIdx}`);
    try {
      // 取当前 App 登录会话的 B站 Cookie 传给服务器
      const cookies: string[] = [];
      try {
        const platform = await getPlatform();
        const state = await platform.getSessionState();
        const current = state.sessions.find((s: any) => s.sid === state.currentSid);
        if (current) {
          if (current.biliCookies?.length) cookies.push(...current.biliCookies);
          if (current.biliSessdata && !cookies.some((c) => c.startsWith("SESSDATA="))) {
            cookies.push(`SESSDATA=${current.biliSessdata}`);
          }
        }
      } catch { /* 取会话失败则交由服务器端现有会话兜底 */ }

      // 盲盒图标按盒子主键（首个非0 gift_id）取：同一类盲盒的多个 gift_id 共用同一个图标
      const iconGiftId =
        box.variants?.find((v) => Number(v.id) > 0)?.id ?? box.id ?? variant.id;
      const res = await adminFetch(serverApiUrl("/api/admin/blind-box-info"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gift_id: variant.id,
          icon_gift_id: Number(iconGiftId) || variant.id,
          cookies,
        }),
      });
      const data = await res.json();
      if (data.code !== 0 || !data.data) {
        alert(data.message || "从B站获取失败");
        return;
      }
      const info = data.data;
      const boxes = [...config.blind_boxes];
      const vs = [...(boxes[boxIdx].variants ?? [])];
      const existingGifts: BlindBoxGiftItemData[] = vs[vIdx].gifts ?? [];
      // 奖励礼物（手动添加、B站接口不返回的）在回填时保留
      const rewardGifts = existingGifts.filter((g) => g.is_reward);
      vs[vIdx] = {
        ...vs[vIdx],
        gifts: [
          ...(info.gifts ?? []).map((g: any): BlindBoxGiftItemData => ({
            gift_id: Number(g.gift_id) || 0,
            gift_name: String(g.gift_name ?? ""),
            price: Number(g.price) || 0,
            gift_img: g.gift_img ? String(g.gift_img) : undefined,
            chance: g.chance ? String(g.chance) : undefined,
          })),
          ...rewardGifts,
        ],
      };
      boxes[boxIdx] = {
        ...boxes[boxIdx],
        name: info.name || boxes[boxIdx].name,
        icon: info.icon || boxes[boxIdx].icon,
        blind_price: info.blind_price || boxes[boxIdx].blind_price,
        variants: vs,
      };
      applyBlindBoxes(boxes);
      const key = boxes[boxIdx]._k;
      if (key) setExpandedBoxKeys((m) => ({ ...m, [key]: true }));
    } catch (err) {
      alert(err instanceof Error ? err.message : "从B站获取失败");
    } finally {
      setFetchingBoxInfo(null);
    }
  };

  const updateActivity = (index: number, field: keyof ActivityItem, value: string | number | boolean | undefined) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    acts[index] = { ...acts[index], [field]: value } as ActivityItem;
    setConfig({ ...config, synthesis_activities: acts });
  };

  const addActivity = () => {
    if (!config) return;
    setConfig({
      ...config,
      // 新活动加到列表最上方
      synthesis_activities: [
        { name: "", products: [], materials: [] },
        ...config.synthesis_activities,
      ],
    });
  };

  // 选中搜索建议后自动填充产物的名称
  const selectGiftForProduct = (actIndex: number, productIndex: number, name: string) => {
    updateActivityProduct(actIndex, productIndex, name);
    setProductSearch(null);
  };

  // ====== 红包礼物列表（B站无稳定接口，管理员手动维护） ======
  const addRedPocketGift = () => {
    if (!config) return;
    setConfig({
      ...config,
      red_pocket_gifts: [...(config.red_pocket_gifts ?? []), { id: 0, name: "" }],
    });
    setRedPocketCollapsed(false);
  };

  const updateRedPocketGift = (index: number, patch: Partial<RedPocketGiftItemData>) => {
    if (!config) return;
    const list = [...(config.red_pocket_gifts ?? [])];
    list[index] = { ...list[index], ...patch };
    setConfig({ ...config, red_pocket_gifts: list });
  };

  const removeRedPocketGift = (index: number) => {
    if (!config) return;
    setConfig({
      ...config,
      red_pocket_gifts: (config.red_pocket_gifts ?? []).filter((_, i) => i !== index),
    });
  };

  const selectRedPocketGift = (index: number, gift: { id: number; name: string; img: string }) => {
    updateRedPocketGift(index, { id: gift.id, name: gift.name });
    setRedPocketGiftSearch(null);
  };

  // ====== 产物配置（可独立增删，与素材无一一对应关系）=======
  const updateActivityProduct = (actIndex: number, productIndex: number, value: string) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    const products = [...(acts[actIndex].products || [])];
    products[productIndex] = value;
    acts[actIndex] = { ...acts[actIndex], products };
    setConfig({ ...config, synthesis_activities: acts });
  };

  const addActivityProduct = (actIndex: number) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    const products = ["", ...(acts[actIndex].products || [])];
    acts[actIndex] = { ...acts[actIndex], products };
    setConfig({ ...config, synthesis_activities: acts });
  };

  const removeActivityProduct = (actIndex: number, productIndex: number) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    const products = [...(acts[actIndex].products || [])];
    products.splice(productIndex, 1);
    acts[actIndex] = { ...acts[actIndex], products };
    setConfig({ ...config, synthesis_activities: acts });
  };

  // ====== 素材配置（可独立增删，数量不必与产物相同）=======
  const updateActivityMaterial = (actIndex: number, materialIndex: number, value: string) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    const materials = [...(acts[actIndex].materials || [])];
    materials[materialIndex] = value;
    acts[actIndex] = { ...acts[actIndex], materials };
    setConfig({ ...config, synthesis_activities: acts });
  };

  const addActivityMaterial = (actIndex: number) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    const materials = ["", ...(acts[actIndex].materials || [])];
    acts[actIndex] = { ...acts[actIndex], materials };
    setConfig({ ...config, synthesis_activities: acts });
  };

  const removeActivityMaterial = (actIndex: number, materialIndex: number) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    const materials = [...(acts[actIndex].materials || [])];
    materials.splice(materialIndex, 1);
    acts[actIndex] = { ...acts[actIndex], materials };
    setConfig({ ...config, synthesis_activities: acts });
  };

  const removeActivity = (index: number) => {
    if (!config) return;
    setConfig({
      ...config,
      synthesis_activities: config.synthesis_activities.filter((_, i) => i !== index),
    });
  };

  // 上移下移合成活动条目
  const moveActivity = (index: number, dir: -1 | 1) => {
    if (!config) return;
    const target = index + dir;
    if (target < 0 || target >= config.synthesis_activities.length) return;
    const acts = [...config.synthesis_activities];
    [acts[index], acts[target]] = [acts[target], acts[index]];
    setConfig({ ...config, synthesis_activities: acts });
  };

  // ========== 模拟器活动配置管理（仅外部模拟器网页） ==========
  const addSimulatorActivity = () => {
    if (!config) return;
    setConfig({
      ...config,
      // 新活动加到列表最上方
      simulator_activities: [
        {
          id: "",
          title: "",
          entryImage: "",
          urlTemplate: "",
          enabled: true,
          category: "workshop",
          homeVisible: false,
        },
        ...config.simulator_activities,
      ],
    });
  };
  const updateSimulatorActivity = (
    index: number,
    field: keyof SimulatorActivityItem,
    value: string | number | boolean
  ) => {
    if (!config) return;
    const acts = [...config.simulator_activities];
    acts[index] = { ...acts[index], [field]: value } as SimulatorActivityItem;
    setConfig({ ...config, simulator_activities: acts });
  };
  const removeSimulatorActivity = (index: number) => {
    if (!config) return;
    setConfig({
      ...config,
      simulator_activities: config.simulator_activities.filter((_, i) => i !== index),
    });
  };
  // ========== 推荐主播管理 ==========
  const addRecommendedAnchor = async () => {
    if (!config || !newAnchorUid.trim()) return;
    const uid = Number(newAnchorUid.trim());
    if (!uid || uid <= 0) { alert("请输入正确的UID"); return; }
    if (config.recommended_anchors.some((a) => a.uid === uid)) { alert("该主播已存在"); return; }
    setAddingAnchor(true);
    try {
      // 使用 B站 get_status_info_by_uids API 一次性获取昵称、头像、房间号
      const res = await dataFetch(`/api/tools/streamer-info?uid=${uid}`, { cache: "no-store" });
      const data = await res.json();
      if (data.code !== 0 || !data.data) {
        alert(data.message || "未查询到主播信息");
        return;
      }
      const info = data.data as { uid: number; uname: string; face: string; room_id: number };
      if (!info.uname) {
        alert("未查询到主播昵称，请检查UID是否正确");
        return;
      }
      // 新主播加到列表最上方，随后统一重排 order
      const list = [
        {
          uid,
          uname: info.uname,
          face: info.face ? fixImageUrl(info.face) : undefined,
          room_id: info.room_id || 0,
          visible: true,
          order: 1,
        },
        ...config.recommended_anchors,
      ];
      list.forEach((a, i) => { a.order = i + 1; });
      setConfig({ ...config, recommended_anchors: list });
      setNewAnchorUid("");
    } catch {
      alert("查询主播信息失败");
    }
    setAddingAnchor(false);
  };

  const toggleAnchorVisible = (uid: number) => {
    if (!config) return;
    setConfig({
      ...config,
      recommended_anchors: config.recommended_anchors.map((a) =>
        a.uid === uid ? { ...a, visible: !a.visible } : a,
      ),
    });
  };

  const removeRecommendedAnchor = (uid: number) => {
    if (!config) return;
    setConfig({
      ...config,
      recommended_anchors: config.recommended_anchors.filter((a) => a.uid !== uid),
    });
  };

  const moveRecommendedAnchor = (index: number, dir: -1 | 1) => {
    if (!config) return;
    const list = [...config.recommended_anchors].sort((a, b) => a.order - b.order);
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    // 重新编号 order
    list.forEach((a, i) => { a.order = i + 1; });
    setConfig({ ...config, recommended_anchors: list });
  };

  // 盲盒「卡片」配置：单独作为一个盲盒卡片显示。
  // 「卡片」⊆「盈亏」不变量：显示为独立卡片就必须纳入盈亏统计（含弹幕查询），故勾「卡片」时自动补齐「盈亏」
  const toggleCurrentBoxId = (id: number) => {
    if (!config) return;
    const ids = config.current_activity_blind_box_ids;
    if (ids.includes(id)) {
      setConfig({ ...config, current_activity_blind_box_ids: ids.filter((x) => x !== id) });
      return;
    }
    const profitIds = config.blind_box_profit_ids;
    setConfig({
      ...config,
      current_activity_blind_box_ids: [...ids, id],
      blind_box_profit_ids: profitIds.includes(id) ? profitIds : [...profitIds, id],
    });
  };

  // 盲盒盈亏查询配置：增删可查询盈亏的盲盒 id（有序保留）。
  // 取消「盈亏」时同步取消「卡片」，维持「卡片」⊆「盈亏」
  const toggleProfitBoxId = (id: number) => {
    if (!config) return;
    const ids = config.blind_box_profit_ids;
    if (ids.includes(id)) {
      setConfig({
        ...config,
        blind_box_profit_ids: ids.filter((x) => x !== id),
        current_activity_blind_box_ids: config.current_activity_blind_box_ids.filter((x) => x !== id),
      });
      return;
    }
    setConfig({ ...config, blind_box_profit_ids: [...ids, id] });
  };

  const toggleActivityActive = (index: number) => {
    if (!config) return;
    const acts = [...config.synthesis_activities];
    acts[index] = { ...acts[index], active: !acts[index].active };
    setConfig({ ...config, synthesis_activities: acts });
  };

  // 按用户名或 UID 过滤用户
  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      u.uname.toLowerCase().includes(q) || String(u.mid).includes(q),
    );
  }, [users, userSearch]);

  if (checking) {
    // 静默校验/自动登录中，不渲染任何登录框，避免闪烁
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf9f6]">
        <SafeAreaStyler />
        <WindowTitleBar />
        <div className="w-8 h-8 border-2 border-black/15 border-t-black/40 rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!adminLoggedIn) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf9f6]">
        <SafeAreaStyler />
        <WindowTitleBar />
        <div className="w-full max-w-xs rounded-xl border border-black/10 bg-white p-6 shadow-sm">
          <h1 className="text-base font-bold text-center mb-4">管理员登录</h1>
          {loginError && <p className="text-xs text-[#e74c3c] mb-2 text-center">{loginError}</p>}
          <input
            type="password"
            placeholder="请输入管理密码"
            value={loginForm.password}
            onChange={(e) => setLoginForm({ password: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && handleLogin()}
            className="w-full rounded-lg border border-black/10 px-3 py-2 text-sm mb-3 focus:outline-none focus:border-black/30"
            autoFocus
          />
          <button
            onClick={handleLogin}
            disabled={loginLoading}
            className="w-full rounded-lg bg-[#1f1c17] py-2 text-sm text-white font-medium hover:opacity-90 transition disabled:opacity-50"
          >
            {loginLoading ? "登录中..." : "登录"}
          </button>
        </div>
      </div>
    );
  }

  // 抽奖记录：先按所选月份筛选，再按主播归类
  const filteredMicroLightDraws = microLightDraws.filter((d) =>
    microLightDrawMonth ? d.month === microLightDrawMonth : true,
  );
  const microLightDrawGroups = groupMicroLightDraws(filteredMicroLightDraws);

  return (
    <div className="admin-root min-h-screen bg-[#faf9f6] py-2 px-2 overflow-x-hidden" style={{ paddingTop: "calc(var(--safe-top, 0px) + 8px)" }}>
      <SafeAreaStyler />
      <WindowTitleBar />
      <div className="max-w-3xl mx-auto space-y-2">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold">管理后台</h1>
            <button
              onClick={() => window.location.reload()}
              className="flex items-center gap-1 rounded-lg border border-black/10 bg-white px-2 py-1 text-xs text-black/50 transition hover:border-black/25 hover:text-black/80"
              title="刷新页面"
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 8a6 6 0 1 1-1.76-4.24M14 2v4h-4" />
              </svg>
              刷新
            </button>
          </div>
          <a
            href="/"
            className="rounded-lg border border-black/10 bg-white px-3 py-1.5 text-xs text-black/50 transition hover:border-black/25 hover:text-black/80"
          >
            返回首页
          </a>
        </div>

        {/* 自动抢天选/红包：服务器扫描管理 */}
        <LotteryScanAdmin />

        {/* bao 飘屏监听：监听账号（主账号/备用）与数据异常时间段 */}
        <BaoListenerAdmin />

        {/* 医药费守护提醒：监听指定主播的多人接力 PK，需要抢医药费时 Bark 提醒 */}
        <MedicalGuardAdmin />

        {/* 点歌听「软件内播放」：服务器音乐账号（扫码登录） */}
        <MusicAccountAdmin />

        {/* 数据加载失败提示 */}
        {loadError && (
          <div className="rounded-xl border border-[#e74c3c]/30 bg-[#fdf0ef] p-2">
            <p className="text-sm text-[#e74c3c] font-medium">无法连接服务器，请检查网络或服务器状态</p>
            <button
              onClick={() => loadData()}
              className="mt-2 text-xs text-[#e74c3c] underline hover:opacity-70"
            >
              重新加载
            </button>
          </div>
        )}

        {/* Users */}
        <div className="rounded-xl border border-black/10 bg-white/80 p-2">
          <div className="flex items-center justify-between mb-1.5 gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <h2 className="truncate text-sm font-bold">
                用户列表 ({usersLoaded ? filteredUsers.length : usersStats?.total ?? 0})
              </h2>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {usersLoaded && (
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="搜索用户名 / UID"
                  className="w-28 rounded-lg border border-black/10 px-2.5 py-1.5 text-xs focus:outline-none focus:border-black/30 sm:w-44"
                />
              )}
              <button
                type="button"
                onClick={loadUsers}
                disabled={usersLoading}
                className="rounded-lg border border-[#00a1d6]/40 bg-[#00a1d6]/5 px-2.5 py-1.5 text-xs text-[#00a1d6] transition hover:bg-[#00a1d6]/10 disabled:opacity-50"
              >
                {usersLoading ? "加载中..." : usersLoaded ? "刷新列表" : "加载列表"}
              </button>
            </div>
          </div>
          {!usersLoaded ? (
            <div className="mb-1.5 flex flex-wrap gap-x-6 text-[10px] text-black/45">
              <span>总用户 {usersStats?.total ?? 0}</span>
              <span>本机 {usersStats?.local ?? 0}</span>
              <span>
                电脑/安卓/iOS/web/未知 ={" "}
                {usersStats
                  ? `${usersStats.platforms.desktop}/${usersStats.platforms.android}/${usersStats.platforms.ios}/${usersStats.platforms.web}/${usersStats.platforms.unknown}`
                  : "0/0/0/0/0"}
              </span>
              <span>近7天/30天活跃 = {usersStats?.recent7d ?? 0}/{usersStats?.recent30d ?? 0}</span>
            </div>
          ) : (
            (() => {
              let s = 0, n = 0, u = 0;
              let dPc = 0, dAndroid = 0, dIos = 0, dWeb = 0, dUnknown = 0;
              for (const user of filteredUsers) {
                if (user.streamerStatus === "streamer") s++;
                else if (user.streamerStatus === "non-streamer") n++;
                else u++;
                const p = latestPlatform(user);
                if (p === "desktop") dPc++;
                else if (p === "android") dAndroid++;
                else if (p === "ios") dIos++;
                else if (p === "web") dWeb++;
                else dUnknown++;
              }
              // 快速列表不计算主播状态，全部为 undefined 时隐藏该行
              const hasStreamerStatus = filteredUsers.some((x) => x.streamerStatus !== undefined);
              return (
                <div className="mb-1.5 flex flex-wrap gap-x-6 text-[10px] text-black/45">
                  {hasStreamerStatus && <span>主播/非主播/未判定 = {s}/{n}/{u}</span>}
                  <span>电脑/安卓/iOS/web/未知 = {dPc}/{dAndroid}/{dIos}/{dWeb}/{dUnknown}</span>
                </div>
              );
            })()
          )}
          {!usersLoaded ? (
            <p className="text-xs text-black/30">
              点击右上角“加载列表”查看用户（共 {usersStats?.total ?? 0} 个）。
            </p>
          ) : filteredUsers.length === 0 ? (
            <p className="text-xs text-black/30">{users.length === 0 ? "暂无用户" : "无匹配用户"}</p>
          ) : (
            <div
              className="space-y-1 max-h-80 overflow-y-auto"
              onScroll={(e) => {
                const el = e.currentTarget;
                // 滚动接近底部时再渲染 50 条
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 60) {
                  setUserVisible((v) => (v < filteredUsers.length ? Math.min(v + 50, filteredUsers.length) : v));
                }
              }}
            >
              {filteredUsers.slice(0, userVisible).map((user) => (
                <div key={user.mid} className={`flex items-center gap-2 rounded-lg border p-1.5 ${user.isCurrent ? "border-[#00a1d6] bg-[#eef3fb]" : "border-black/10"}`}>
                  {user.face ? <img src={fixImageUrl(user.face)} alt="" className="w-8 h-8 rounded-full flex-shrink-0 bg-black/5" /> : <div className="w-8 h-8 rounded-full flex-shrink-0 bg-black/5" />}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start gap-1.5">
                      <span className="text-sm font-medium min-w-0 break-all leading-snug">{user.uname}</span>
                      {user.streamerStatus === "streamer"
                        ? <span className="text-[10px] px-1.5 rounded bg-[#e54d4c]/10 text-[#e54d4c] shrink-0">主播</span>
                        : user.streamerStatus === "non-streamer"
                        ? <span className="text-[10px] px-1.5 rounded bg-black/5 text-black/40 shrink-0">非主播</span>
                        : user.streamerStatus === "unknown"
                        ? <span className="text-[10px] px-1.5 rounded bg-black/5 text-black/25 shrink-0">未判定</span>
                        : null}
                      {user.isLocal && <span className="text-[10px] px-1.5 rounded bg-[#2ecc71]/10 text-[#2ecc71] shrink-0">本机</span>}
                    </div>
                    <div className="text-[10px] text-black/30 mt-0.5">UID {user.mid}</div>
                    <div className="text-[10px] text-black/30 mt-0.5">更新: {new Date(user.updatedAt).toLocaleString("zh-CN")}</div>
                    <div
                      className="text-[10px] text-black/40 mt-0.5 flex items-center gap-1 min-w-0"
                      title={user.devices && user.devices.length > 0
                        ? user.devices.map((d) => `${PLATFORM_LABEL[d.platform] ?? d.platform}${deviceSummary(d) ? " · " + deviceSummary(d) : ""}（${new Date(d.lastSeen).toLocaleString("zh-CN")}）`).join("\n")
                        : undefined}
                    >
                      <span className="shrink-0">设备:</span>
                      <span className="text-[10px] px-1.5 rounded bg-[#00a1d6]/10 text-[#00a1d6] shrink-0">
                        {(() => {
                          const p = latestPlatform(user);
                          return p ? PLATFORM_LABEL[p] ?? p : "未知";
                        })()}
                      </span>
                      {user.devices && user.devices.length > 0 && deviceSummary(user.devices[0]) && (
                        <span className="truncate">
                          {deviceSummary(user.devices[0])}
                          {user.devices.length > 1 && ` 等${user.devices.length}台`}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {user.isLocal ? (
                      !user.isCurrent && (
                        <button
                          onClick={() => handleImpersonate(user).then(() => { window.location.href = pageUrl("/"); })}
                          className="rounded-lg border border-black/10 bg-white px-3 py-1 text-xs text-black/60 hover:bg-black/5 transition"
                        >
                          切换
                        </button>
                      )
                    ) : (
                      <button
                        onClick={() => loadRemoteAndSwitch(user)}
                        className="rounded-lg border border-[#2ecc71]/30 bg-[#2ecc71]/5 px-2 py-1 text-[10px] text-[#2ecc71] hover:bg-[#2ecc71]/10 transition"
                        title="从服务器查看该用户数据（本机无其登录凭证，仅可查看）"
                      >
                        查看数据
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {filteredUsers.length > userVisible && (
                <p className="py-1 text-center text-[10px] text-black/35">
                  已显示 {userVisible} / {filteredUsers.length}，继续向下滚动加载更多
                </p>
              )}
            </div>
          )}
        </div>

        {/* 主播信息查询（直播间状态 + 昵称两个公开接口并行查询，整合去重展示） */}
        <div className="rounded-xl border border-black/10 bg-white/80 p-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold">主播信息查询</h2>
            <span className="text-[10px] text-black/35">/api/medical/room-id + /api/tools/streamer-info</span>
          </div>
          <p className="text-[10px] text-black/40">
            输入 UID，一次查询直播间状态（是否为主播）与昵称/头像/开播状态。公开接口，无需登录凭证。
          </p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              value={anchorUid}
              onChange={(e) => setAnchorUid(e.target.value.replace(/[^\d]/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && queryAnchorInfo()}
              placeholder="输入 UID"
              className="flex-1 rounded-lg border border-black/10 px-2.5 py-1.5 text-xs focus:outline-none focus:border-black/30"
            />
            <button
              onClick={queryAnchorInfo}
              disabled={anchorQuerying}
              className="flex-shrink-0 rounded-lg bg-[#1f1c17] px-4 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
            >
              {anchorQuerying ? "查询中…" : "查询"}
            </button>
          </div>
          {anchorError && <p className="text-[11px] text-[#e74c3c]">{anchorError}</p>}
          {anchorResult && (
            <div className="flex items-center gap-2 rounded-lg border border-black/10 bg-black/[0.02] px-2 py-1.5">
              {anchorResult.face ? (
                <img src={fixImageUrl(anchorResult.face)} alt="" className="w-8 h-8 rounded-full flex-shrink-0 bg-black/5" />
              ) : (
                <div className="w-8 h-8 rounded-full flex-shrink-0 bg-black/5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-medium truncate">{anchorResult.uname || "未获取到昵称"}</span>
                  {anchorResult.roomStatus !== null && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                        anchorResult.roomStatus === 1 ? "bg-[#e54d4c]/10 text-[#e54d4c]" : "bg-black/5 text-black/40"
                      }`}
                    >
                      {anchorResult.roomStatus === 1 ? "有房 · 主播" : "无房 · 非主播"}
                    </span>
                  )}
                  <span className="text-[10px] px-1.5 py-0.5 rounded shrink-0 bg-black/5 text-black/50">
                    {anchorResult.live_status === 1 ? "直播中" : anchorResult.live_status === 2 ? "轮播" : "未开播"}
                  </span>
                </div>
                <div className="text-[10px] text-black/35 mt-0.5">
                  UID {anchorResult.uid} · 房间 {anchorResult.roomId || "无"}
                  {anchorResult.roomStatus !== null && ` · roomStatus=${anchorResult.roomStatus}`}
                  {anchorResult.title && <span className="truncate"> · {anchorResult.title}</span>}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Config：每个配置模块为独立可折叠卡片，卡片标题栏右侧带各自的“保存配置”按钮 */}
        {config && (
          <div className="space-y-2">
            <div>
              <h2 className="text-sm font-bold">配置管理</h2>
              <p className="mt-1 text-[10px] text-black/40">
                每个卡片的“保存配置”只保存该卡片对应模块，不会把其他卡片未保存的编辑一起提交。
              </p>
            </div>

            {/* 首屏通知（冷启动弹窗） */}
            <ConfigCard
              title="首屏通知"
              collapsed={firstScreenNoticeCollapsed}
              onToggle={() => setFirstScreenNoticeCollapsed((v) => !v)}
              onSave={() => saveSection("first-screen-notice", ["first_screen_notice"])}
              saved={savedSection === "first-screen-notice"}
            >
              <p className="text-[10px] text-black/40">
                客户端冷启动时弹出一次，同一版本只展示一次。普通保存不会重新弹；点“保存并作为新通知推送”会把版本号 +1，所有已读用户下次冷启动会再次看到。
              </p>
              <label className="flex items-center gap-2 text-[11px] text-black/70">
                <input
                  type="checkbox"
                  checked={config.first_screen_notice.enabled}
                  onChange={(e) => updateFirstScreenNotice({ enabled: e.target.checked })}
                />
                启用首屏通知
              </label>
              <input
                value={config.first_screen_notice.title}
                onChange={(e) => updateFirstScreenNotice({ title: e.target.value })}
                maxLength={60}
                placeholder="标题，例如：重要通知"
                className="w-full rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
              />
              <textarea
                value={config.first_screen_notice.content}
                onChange={(e) => updateFirstScreenNotice({ content: e.target.value })}
                maxLength={2000}
                placeholder="通知内容，支持换行..."
                rows={4}
                className="w-full resize-y rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-black/40">当前版本：{config.first_screen_notice.revision}</span>
                <button
                  type="button"
                  onClick={handleRepublishFirstScreenNotice}
                  className="rounded-lg border border-[#00a1d6] px-2.5 py-1 text-[11px] font-medium text-[#00a1d6] transition hover:bg-[#e6f7fd]"
                >
                  保存并作为新通知推送
                </button>
              </div>
            </ConfigCard>

            {/* 帮助页公告 */}
            <ConfigCard
              title="帮助页公告"
              collapsed={announcementCollapsed}
              onToggle={() => setAnnouncementCollapsed((v) => !v)}
              onSave={() => saveSection("announcement", ["announcement"])}
              saved={savedSection === "announcement"}
            >
              <p className="text-[10px] text-black/40">显示在“帮助”页面最上方的公告内容，留空则不显示公告卡片。支持换行。</p>
              <textarea
                value={config.announcement ?? ""}
                onChange={(e) => setConfig({ ...config, announcement: e.target.value })}
                placeholder="在此输入公告内容..."
                rows={3}
                className="w-full resize-y rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
              />
            </ConfigCard>

            {/* 帮助页投票卡片（显示开关 / 开启开关 / 主题 / 说明 / 按钮文字） */}
            <ConfigCard
              title="帮助页投票"
              collapsed={voteCollapsed}
              onToggle={() => setVoteCollapsed((v) => !v)}
              onSave={() => saveSection("vote", ["vote"])}
              saved={savedSection === "vote"}
            >
              <p className="text-[10px] text-black/40">
                显示在“帮助”页面公告下方的投票卡片。“显示”不勾选时整卡不显示；“开启”关闭后按钮区只显示“不可参加”。仅登录用户可参与，每个账号只能投一次、可随时更改选项。
              </p>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <label className="flex items-center gap-1.5 text-[11px] text-black/70">
                  <input
                    type="checkbox"
                    checked={config.vote.visible}
                    onChange={(e) => setConfig({ ...config, vote: { ...config.vote, visible: e.target.checked } })}
                  />
                  显示
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-black/70">
                  <input
                    type="checkbox"
                    checked={config.vote.enabled}
                    onChange={(e) => setConfig({ ...config, vote: { ...config.vote, enabled: e.target.checked } })}
                  />
                  开启（关闭后页面显示“不可参加”）
                </label>
              </div>
              <input
                value={config.vote.title}
                onChange={(e) => setConfig({ ...config, vote: { ...config.vote, title: e.target.value } })}
                maxLength={60}
                placeholder="投票主题，例如：下期活动想看什么？"
                className="w-full rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
              />
              <textarea
                value={config.vote.description}
                onChange={(e) => setConfig({ ...config, vote: { ...config.vote, description: e.target.value } })}
                maxLength={500}
                placeholder="主题说明（支持换行）"
                rows={2}
                className="w-full resize-y rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
              />
              <div className="flex items-center gap-2">
                <input
                  value={config.vote.yesText}
                  onChange={(e) => setConfig({ ...config, vote: { ...config.vote, yesText: e.target.value } })}
                  maxLength={10}
                  placeholder="“赞成”按钮文字"
                  className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
                />
                <input
                  value={config.vote.noText}
                  onChange={(e) => setConfig({ ...config, vote: { ...config.vote, noText: e.target.value } })}
                  maxLength={10}
                  placeholder="“反对”按钮文字"
                  className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
                />
              </div>
            </ConfigCard>

            {/* 帮助页常见问题（可折叠，默认折叠） */}
            <ConfigCard
              title="帮助页常见问题"
              collapsed={faqCollapsed}
              onToggle={() => setFaqCollapsed((v) => !v)}
              onSave={() => saveSection("faq", ["faq"])}
              saved={savedSection === "faq"}
            >
              <p className="text-[10px] text-black/40">显示在“帮助”页面“开机自启动”下方的“常见问题”卡片，每个问题为可展开折叠项（默认折叠）。全部留空则不显示该卡片。</p>
              <div className="flex justify-end">
                <button
                  onClick={() => setConfig({ ...config, faq: [{ q: "", a: "" }, ...(config.faq ?? [])] })}
                  className="text-xs text-[#00a1d6] hover:underline shrink-0"
                >
                  + 添加问题
                </button>
              </div>
              {(config.faq ?? []).length === 0 && (
                <p className="text-[10px] text-black/30">暂无问题</p>
              )}
              <div className="space-y-1">
                {(config.faq ?? []).map((item, i) => (
                  <div key={i} className="rounded-lg border border-black/10 p-1.5 space-y-1">
                    <div className="flex items-center gap-2">
                      <input
                        value={item.q}
                        onChange={(e) => {
                          const faq = [...(config.faq ?? [])];
                          faq[i] = { ...faq[i], q: e.target.value };
                          setConfig({ ...config, faq });
                        }}
                        placeholder="问题"
                        className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                      />
                      <button
                        onClick={() => {
                          const faq = (config.faq ?? []).filter((_, idx) => idx !== i);
                          setConfig({ ...config, faq });
                        }}
                        className="text-xs text-[#e74c3c] hover:underline shrink-0"
                      >
                        删除
                      </button>
                    </div>
                    <textarea
                      value={item.a}
                      onChange={(e) => {
                        const faq = [...(config.faq ?? [])];
                        faq[i] = { ...faq[i], a: e.target.value };
                        setConfig({ ...config, faq });
                      }}
                      placeholder="回答（支持换行）"
                      rows={3}
                      className="w-full resize-y rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
                    />
                  </div>
                ))}
              </div>
            </ConfigCard>

            {/* 帮助页微信群二维码（扫码反馈） */}
            <ConfigCard
              title="帮助页微信群二维码"
              collapsed={wechatQrCollapsed}
              onToggle={() => setWechatQrCollapsed((v) => !v)}
              onSave={() => saveSection("wechat-qr", ["wechat_qr_url"])}
              saved={savedSection === "wechat-qr"}
            >
              <p className="text-[10px] text-black/40">“帮助”页面反馈卡片的微信群二维码图片，点“上传本地文件”上传到服务器（上传后需点卡片右上角“保存配置”）。留空则显示默认二维码。</p>
              <div className="flex items-center gap-2">
                {(config.wechat_qr_url ?? "").trim() === "" ? (
                  <div className="w-20 h-20 rounded border border-dashed border-black/15 shrink-0 flex items-center justify-center text-[10px] text-black/30">未配置</div>
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={
                      (config.wechat_qr_url ?? "").trim().startsWith("/")
                        ? serverApiUrl((config.wechat_qr_url ?? "").trim())
                        : fixImageUrl((config.wechat_qr_url ?? "").trim())
                    }
                    alt="微信群二维码预览"
                    className="w-20 h-20 rounded border border-black/10 object-contain shrink-0 bg-white"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.visibility = "hidden";
                    }}
                  />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <input
                    value={config.wechat_qr_url ?? ""}
                    onChange={(e) => setConfig({ ...config, wechat_qr_url: e.target.value })}
                    placeholder="二维码图片链接（留空则用默认二维码）"
                    className="w-full rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                  />
                  <label className={`inline-block text-xs ${qrUploading !== null ? "text-black/40" : "text-[#00a1d6] hover:underline"} cursor-pointer`}>
                    {qrUploading !== null ? qrUploading : "上传本地文件"}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
                      className="hidden"
                      disabled={qrUploading !== null}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        // 清空以便同一文件重选时也能触发 onChange
                        e.target.value = "";
                        if (file) void uploadWechatQrFile(file);
                      }}
                    />
                  </label>
                </div>
              </div>
            </ConfigCard>

            {/* 帮助页「赞助作者」名单 */}
            <div className="rounded-xl border border-black/10 bg-white/70 p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold">帮助页「赞助作者」名单</h2>
                <span className="text-[10px] text-black/40">按金额从高到低</span>
              </div>
              <p className="text-[10px] text-black/40">
                显示在“帮助”页面「分享B瓜」卡片下方的「软件的衣食父母」名单。填写 UID 与打赏金额后点「添加」；同一 UID 再次添加会覆盖金额。头像和昵称按 UID 自动获取。下方「昵称赞助者」不填 UID，昵称+金额点「保存」即可（头像固定 ❤️，显示在名单最下方）。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={supportSponsorUid}
                  onChange={(e) => setSupportSponsorUid(e.target.value.replace(/[^\d]/g, ""))}
                  placeholder="UID"
                  inputMode="numeric"
                  className="w-28 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                />
                <input
                  value={supportSponsorAmount}
                  onChange={(e) => setSupportSponsorAmount(e.target.value.replace(/[^\d.]/g, ""))}
                  placeholder="打赏金额（元）"
                  inputMode="decimal"
                  className="w-32 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                />
                <button
                  onClick={addSupportSponsor}
                  disabled={supportSponsorBusy}
                  className="rounded bg-[#e58e26] px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {supportSponsorBusy ? "处理中…" : "添加"}
                </button>
                {supportSponsorSaved && <span className="text-[10px] text-[#2ecc71]">已添加 ✓</span>}
                <span className="ml-auto text-[10px] text-black/40">共 {supportSponsors.length} 人</span>
              </div>
              {/* 昵称赞助者：不填 UID 的可编辑条目（昵称 + 金额），帮助页名单固定显示在最下方 */}
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-black/20 px-2 py-1.5">
                <span className="shrink-0 text-[10px] font-medium text-black/50">昵称赞助者</span>
                <input
                  value={supportAnonName}
                  onChange={(e) => setSupportAnonName(e.target.value)}
                  placeholder="匿名赞助者"
                  maxLength={20}
                  className="w-36 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                />
                <input
                  value={supportAnonAmount}
                  onChange={(e) => setSupportAnonAmount(e.target.value.replace(/[^\d.]/g, ""))}
                  placeholder="打赏金额（元）"
                  inputMode="decimal"
                  className="w-32 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                />
                <button
                  onClick={saveSupportAnonSponsor}
                  disabled={supportSponsorBusy}
                  className="rounded bg-[#e58e26] px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {supportSponsorBusy ? "处理中…" : "保存"}
                </button>
                {supportAnonSaved && <span className="text-[10px] text-[#2ecc71]">已保存 ✓</span>}
                <span className="text-[10px] text-black/40">头像固定 ❤️，显示在帮助页名单最下方</span>
              </div>
              {supportSponsors.length === 0 ? (
                <p className="text-[10px] text-black/30">暂无赞助者</p>
              ) : (
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {supportSponsors.map((s, i) => (
                    <div key={s.uid} className="flex items-center gap-2 rounded-lg border border-black/10 px-2 py-1">
                      <span className="w-5 shrink-0 text-right text-[10px] text-black/30">{i + 1}</span>
                      <span className="text-xs text-black/70">
                        {s.uid === 0 ? s.uname || "匿名赞助者" : `UID ${s.uid}`}
                      </span>
                      <span className="text-xs font-semibold text-[#e58e26]">¥{s.amount}</span>
                      <button
                        onClick={() => removeSupportSponsor(s.uid)}
                        disabled={supportSponsorBusy}
                        className="ml-auto shrink-0 text-[10px] text-red-500 hover:underline disabled:opacity-40"
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 主播活动素材上传（可折叠，默认折叠） */}
            <ConfigCard
              title="主播活动素材上传"
              collapsed={materialsCollapsed}
              onToggle={() => setMaterialsCollapsed((v) => !v)}
              onSave={() => saveSection("materials", ["anchor_activity_materials"])}
              saved={savedSection === "materials"}
            >
              <p className="text-[10px] text-black/40">显示在“主播”页面“其他”tab 顶部的“活动素材下载”卡片，每个素材含名称与图片链接（gif 或静态图片）。链接可直接粘贴远程地址，也可点“上传本地文件”上传到服务器（上传后需点卡片右上角“保存配置”）。全部留空则不显示该卡片。</p>
              <div className="flex justify-end">
                <button
                  onClick={() => setConfig({ ...config, anchor_activity_materials: [{ name: "", url: "" }, ...(config.anchor_activity_materials ?? [])] })}
                  className="text-xs text-[#00a1d6] hover:underline shrink-0"
                >
                  + 添加素材
                </button>
              </div>
              {(config.anchor_activity_materials ?? []).length === 0 && (
                <p className="text-[10px] text-black/30">暂无素材</p>
              )}
              <div className="space-y-1">
                {(config.anchor_activity_materials ?? []).map((item, i) => (
                  <div key={i} className="rounded-lg border border-black/10 p-1.5 space-y-1">
                    <div className="flex items-center gap-2">
                      <input
                        value={item.name}
                        onChange={(e) => {
                          const list = [...(config.anchor_activity_materials ?? [])];
                          list[i] = { ...list[i], name: e.target.value };
                          setConfig({ ...config, anchor_activity_materials: list });
                        }}
                        placeholder="素材名称"
                        className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                      />
                      <button
                        onClick={() => {
                          const list = (config.anchor_activity_materials ?? []).filter((_, idx) => idx !== i);
                          setConfig({ ...config, anchor_activity_materials: list });
                        }}
                        className="text-xs text-[#e74c3c] hover:underline shrink-0"
                      >
                        删除
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        value={item.url}
                        onChange={(e) => {
                          const list = [...(config.anchor_activity_materials ?? [])];
                          list[i] = { ...list[i], url: e.target.value };
                          setConfig({ ...config, anchor_activity_materials: list });
                        }}
                        placeholder="图片链接（gif 或静态图片）"
                        className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                      />
                      <label className={`text-xs shrink-0 ${materialUploading?.idx === i ? "text-black/40" : "text-[#00a1d6] hover:underline"} ${materialUploading !== null && materialUploading.idx !== i ? "opacity-50 pointer-events-none" : ""} cursor-pointer`}>
                        {materialUploading?.idx === i ? materialUploading.text : "上传本地文件"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
                          className="hidden"
                          disabled={materialUploading !== null}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            // 清空以便同一文件重选时也能触发 onChange
                            e.target.value = "";
                            if (file) void uploadMaterialFile(i, file);
                          }}
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </ConfigCard>

            {/* 官方入场提示（可折叠，默认折叠） */}
            <ConfigCard
              title="官方入场提示"
              collapsed={officialEntryCollapsed}
              onToggle={() => setOfficialEntryCollapsed((v) => !v)}
              onSave={() => saveSection("official-entry", ["official_entry_styles"])}
              saved={savedSection === "official-entry"}
            >
              <p className="text-[10px] text-black/40">“主播”页面“展示”tab“入场提示”卡片中的官方动画选项（与“粒子聚散”单选互斥）。每个动画含名称、视频地址（B站 web_mp4 直链）与配套 JSON 地址（web_mp4_json），保存后主播面板即可选择、预览与使用。</p>
              <div className="flex justify-end">
                <button
                  onClick={() =>
                    setConfig({
                      ...config,
                      official_entry_styles: [
                        { id: `oes_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: "", video: "", json: "" },
                        ...(config.official_entry_styles ?? []),
                      ],
                    })
                  }
                  className="text-xs text-[#00a1d6] hover:underline shrink-0"
                >
                  + 添加官方动画
                </button>
              </div>
              {(config.official_entry_styles ?? []).length === 0 && (
                <p className="text-[10px] text-black/30">暂无官方动画（添加后会出现在主播“入场提示”卡片中）</p>
              )}
              <div className="space-y-1">
                {(config.official_entry_styles ?? []).map((item, i) => (
                  <div key={item.id || i} className="rounded-lg border border-black/10 p-1.5 space-y-1">
                    <div className="flex items-center gap-2">
                      <input
                        value={item.name}
                        onChange={(e) => {
                          const list = [...(config.official_entry_styles ?? [])];
                          list[i] = { ...list[i], name: e.target.value };
                          setConfig({ ...config, official_entry_styles: list });
                        }}
                        placeholder="动画名称（面板选项文字）"
                        className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                      />
                      <button
                        onClick={() => {
                          const list = (config.official_entry_styles ?? []).filter((_, idx) => idx !== i);
                          setConfig({ ...config, official_entry_styles: list });
                        }}
                        className="text-xs text-[#e74c3c] hover:underline shrink-0"
                      >
                        删除
                      </button>
                    </div>
                    <input
                      value={item.video}
                      onChange={(e) => {
                        const list = [...(config.official_entry_styles ?? [])];
                        list[i] = { ...list[i], video: e.target.value };
                        setConfig({ ...config, official_entry_styles: list });
                      }}
                      placeholder="视频地址（web_mp4 直链）"
                      className="w-full rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                    />
                    <input
                      value={item.json}
                      onChange={(e) => {
                        const list = [...(config.official_entry_styles ?? [])];
                        list[i] = { ...list[i], json: e.target.value };
                        setConfig({ ...config, official_entry_styles: list });
                      }}
                      placeholder="JSON 地址（web_mp4_json 直链）"
                      className="w-full rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                    />
                  </div>
                ))}
              </div>
            </ConfigCard>

            {/* Blind boxes */}
            <ConfigCard
              title="盲盒配置"
              collapsed={blindBoxCollapsed}
              onToggle={() => setBlindBoxCollapsed((v) => !v)}
              onSave={() =>
                saveSection("blind-boxes", [
                  "blind_boxes",
                  "current_activity_blind_box_ids",
                  "blind_box_profit_ids",
                ])
              }
              saved={savedSection === "blind-boxes"}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-[10px] text-black/40">☑盈亏 = 纳入“全部盲盒”下拉框，弹幕查询盈亏涵盖该盲盒；☑卡片 = 单独作为一个盲盒卡片显示（需先勾「盈亏」）</p>
                <button onClick={addBlindBox} className="text-xs text-[#00a1d6] hover:underline shrink-0">+ 添加盲盒</button>
              </div>
              <div className="space-y-1">
                {/* 所有盲盒统一逻辑：心动/幸运盲盒同样可勾选、可排序，无默认固定状态 */}
                {config.blind_boxes.map((box, realIndex) => {
                  const boxKey = box._k ?? `idx_${realIndex}`;
                  const expanded = !!expandedBoxKeys[boxKey];
                  const dimmed =
                    !config.current_activity_blind_box_ids.includes(box.id) &&
                    !config.blind_box_profit_ids.includes(box.id);
                  return (
                  <div key={boxKey} className={`rounded-lg border border-black/10 ${dimmed ? "opacity-50" : ""}`}>
                    {/* 标题行 = 折叠选项卡：箭头 + 排序 + 图标 + 名称 + gift_id + 单价 */}
                    <div
                      onClick={() => setExpandedBoxKeys((m) => ({ ...m, [boxKey]: !m[boxKey] }))}
                      className="flex items-center gap-2 flex-wrap px-2 py-1.5 cursor-pointer hover:bg-black/[0.03]"
                    >
                      <svg className={`w-3 h-3 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" /></svg>
                      <div className="flex flex-col shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => moveBlindBox(realIndex, -1)}
                          disabled={realIndex === 0}
                          className="admin-move-btn"
                          title="上移"
                        >▲</button>
                        <button
                          onClick={() => moveBlindBox(realIndex, 1)}
                          disabled={realIndex === config.blind_boxes.length - 1}
                          className="admin-move-btn"
                          title="下移"
                        >▼</button>
                      </div>
                      {/* 卡片 / 盈亏：置于上下移按钮之后、上下两行堆叠，标题行直接可见状态 */}
                      <div className="flex flex-col shrink-0 gap-0.5" onClick={(e) => e.stopPropagation()}>
                        <label className="flex items-center gap-1 shrink-0" title="单独作为一个盲盒卡片显示（需先勾选「盈亏」，卡片必然纳入盈亏统计）">
                          <input
                            type="checkbox"
                            checked={box.id > 0 && config.current_activity_blind_box_ids.includes(box.id)}
                            onChange={() => toggleCurrentBoxId(box.id)}
                            disabled={box.id <= 0 || !config.blind_box_profit_ids.includes(box.id)}
                            className="w-3.5 h-3.5 accent-[#00a1d6] disabled:opacity-40"
                          />
                          <span className={`text-[10px] ${box.id > 0 && !config.blind_box_profit_ids.includes(box.id) ? "text-black/30" : "text-black/50"}`}>卡片</span>
                        </label>
                        <label className="flex items-center gap-1 shrink-0" title="纳入“全部盲盒”下拉框，弹幕查询盈亏涵盖该盲盒">
                          <input
                            type="checkbox"
                            checked={box.id > 0 && config.blind_box_profit_ids.includes(box.id)}
                            onChange={() => toggleProfitBoxId(box.id)}
                            disabled={box.id <= 0}
                            className="w-3.5 h-3.5 accent-[#00a1d6]"
                          />
                          <span className="text-[10px] text-black/50">盈亏</span>
                        </label>
                      </div>
                      {/* 图标：点击弹出链接编辑框 */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIconEditor({
                            title: "盲盒图标链接",
                            value: box.icon,
                            apply: (v) => updateBlindBox(realIndex, "icon", v),
                          });
                        }}
                        title="点击编辑图标链接"
                        className="w-7 h-7 rounded shrink-0 border border-dashed border-black/20 flex items-center justify-center overflow-hidden hover:border-[#00a1d6]"
                      >
                        {box.icon ? (
                          <img src={box.icon} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-[9px] text-black/30">图</span>
                        )}
                      </button>
                      {/* 名称输入 + 下拉搜索建议 */}
                      <div className="relative flex-1 min-w-[70px]" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="text"
                          value={box.name}
                          onChange={(e) => {
                            // 名称可自由自定义（过期盲盒搜索不到时直接手输），不清空已有 id
                            updateBlindBox(realIndex, "name", e.target.value);
                            setBlindBoxSearchIndex(realIndex);
                          }}
                          onFocus={() => setBlindBoxSearchIndex(realIndex)}
                          onBlur={() => setTimeout(() => setBlindBoxSearchIndex(null), 200)}
                          placeholder="盲盒名称（可搜索，也可直接输入）"
                          className="w-full rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
                        />
                        {blindBoxSearchIndex === realIndex && box.name.trim() && (
                          <div className="absolute z-10 mt-1 w-full rounded-lg border border-black/10 bg-white shadow-lg max-h-40 overflow-y-auto">
                            {searchGiftsByName(box.name).length > 0 ? (
                              searchGiftsByName(box.name).map((g) => (
                                <button
                                  key={g.id}
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    selectGiftForBlindBox(realIndex, g);
                                  }}
                                  className="flex items-center gap-2 w-full px-2 py-1.5 text-left hover:bg-black/5 text-xs"
                                >
                                  {g.img && <img src={g.img} alt="" className="w-5 h-5 rounded shrink-0" />}
                                  <span className="truncate">{g.name}</span>
                                  <span className="ml-auto text-black/40 shrink-0">id:{g.id}</span>
                                </button>
                              ))
                            ) : (
                              <div className="px-2 py-1.5 text-xs text-black/40">未找到匹配的礼物</div>
                            )}
                          </div>
                        )}
                      </div>
                      {/* gift_id（派生自首个非0 variant，具体 gift_id 在展开区逐个编辑） */}
                      <span
                        title="盒子主键 = 首个非0 gift_id；各 gift_id 在展开区编辑"
                        className="w-[68px] text-right text-xs text-black/50 shrink-0 font-mono"
                      >
                        {box.id || "gift_id"}
                      </span>
                      {/* 单价 */}
                      <label className="flex items-center gap-1 shrink-0" title="盲盒单价（电池），用于计算花费" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="number"
                          value={box.blind_price ?? 0}
                          onChange={(e) => updateBlindBoxPrice(realIndex, e.target.value)}
                          className="w-[58px] rounded border border-black/10 px-1.5 py-1.5 text-xs focus:outline-none focus:border-black/30"
                        />
                        <span className="text-[10px] text-black/40">电池</span>
                      </label>
                    </div>
                    {/* 各 gift_id（variant）明细（折叠卡内；卡片/盈亏已移至标题行） */}
                    {expanded && (
                      <div className="border-t border-black/5 bg-black/[0.03] px-2 py-1.5 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            onClick={() => addBlindBoxVariant(realIndex)}
                            className="text-xs text-[#00a1d6] hover:underline shrink-0"
                            title="同一款盲盒在不同直播间 gift_id 不同，可为该盲盒添加多个 gift_id"
                          >
                            + 添加gift_id
                          </button>
                          <button onClick={() => removeBlindBox(realIndex)} className="text-xs text-[#e74c3c] hover:underline shrink-0 ml-auto">删除</button>
                        </div>
                        {(box.variants ?? []).map((variant, vIdx) => (
                          <div key={vIdx} className="rounded border border-black/10 p-1.5 space-y-1">
                            {/* variant 头部：gift_id 输入 + 从B站获取 + 删除该 gift_id */}
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[10px] text-black/40 shrink-0">gift_id</span>
                              <input
                                type="number"
                                value={variant.id || ""}
                                onChange={(e) => updateBlindBoxVariant(realIndex, vIdx, { id: Number(e.target.value) || 0 })}
                                placeholder="gift_id"
                                title="该 gift_id（过期盲盒搜不到时可直接填写）"
                                className="w-[80px] rounded border border-black/10 px-1.5 py-1 text-xs focus:outline-none focus:border-black/30 shrink-0"
                              />
                              <button
                                onClick={() => fetchBlindBoxFromBili(realIndex, vIdx)}
                                disabled={variant.id <= 0 || fetchingBoxInfo === `${realIndex}_${vIdx}`}
                                className="text-xs text-[#00a1d6] hover:underline disabled:text-black/30 disabled:no-underline shrink-0"
                                title="由服务器代读 B站接口，自动回填名称/单价/该 gift_id 的礼物列表（需先填写 gift_id）"
                              >
                                {fetchingBoxInfo === `${realIndex}_${vIdx}` ? "获取中…" : "从B站获取"}
                              </button>
                              {(box.variants ?? []).length > 1 && (
                                <button
                                  onClick={() => removeBlindBoxVariant(realIndex, vIdx)}
                                  className="text-xs text-[#e74c3c] hover:underline shrink-0"
                                  title="删除该 gift_id（至少保留一个）"
                                >删除该gift_id</button>
                              )}
                            </div>
                            {(variant.gifts ?? []).length === 0 && (
                              <p className="text-[10px] text-black/40">暂无明细。可「从B站获取」，或手动添加（含过期盲盒礼物 / 奖励礼物）</p>
                            )}
                            {(variant.gifts ?? []).map((gift, giftIndex) => (
                              <div key={giftIndex} className="flex items-center gap-1.5">
                                {/* 礼物图标：点击弹出链接编辑框 */}
                                <button
                                  type="button"
                                  onClick={() => setIconEditor({
                                    title: `「${gift.gift_name || "礼物"}」图标链接`,
                                    value: gift.gift_img ?? "",
                                    apply: (v) => updateBlindBoxGift(realIndex, vIdx, giftIndex, { gift_img: v }),
                                  })}
                                  title="点击编辑图标链接"
                                  className="w-6 h-6 rounded shrink-0 border border-dashed border-black/20 flex items-center justify-center overflow-hidden hover:border-[#00a1d6]"
                                >
                                  {gift.gift_img ? (
                                    <img src={gift.gift_img} alt="" className="w-full h-full object-cover" />
                                  ) : (
                                    <span className="text-[8px] text-black/30">图</span>
                                  )}
                                </button>
                                {/* 礼物名称 + 联想搜索 */}
                                <div className="relative flex-1 min-w-[70px]">
                                  <input
                                    type="text"
                                    value={gift.gift_name}
                                    onChange={(e) => {
                                      updateBlindBoxGift(realIndex, vIdx, giftIndex, { gift_name: e.target.value });
                                      setBlindBoxGiftSearch({ box: realIndex, v: vIdx, gift: giftIndex });
                                    }}
                                    onFocus={() => setBlindBoxGiftSearch({ box: realIndex, v: vIdx, gift: giftIndex })}
                                    onBlur={() => setTimeout(() => setBlindBoxGiftSearch(null), 200)}
                                    placeholder="礼物名称（可自由输入）"
                                    className="w-full rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                                  />
                                  {blindBoxGiftSearch?.box === realIndex && blindBoxGiftSearch?.v === vIdx && blindBoxGiftSearch?.gift === giftIndex && gift.gift_name.trim() && (
                                    <div className="absolute z-10 mt-1 w-full rounded-lg border border-black/10 bg-white shadow-lg max-h-40 overflow-y-auto">
                                      {searchGiftsByName(gift.gift_name).length > 0 ? (
                                        searchGiftsByName(gift.gift_name).map((g) => (
                                          <button
                                            key={g.id}
                                            onMouseDown={(e) => {
                                              e.preventDefault();
                                              selectGiftForBlindBoxGift(realIndex, vIdx, giftIndex, g);
                                            }}
                                            className="flex items-center gap-2 w-full px-2 py-1.5 text-left hover:bg-black/5 text-xs"
                                          >
                                            {g.img && <img src={g.img} alt="" className="w-5 h-5 rounded shrink-0" />}
                                            <span className="truncate">{g.name}</span>
                                            <span className="ml-auto text-black/40 shrink-0">id:{g.id}</span>
                                          </button>
                                        ))
                                      ) : (
                                        <div className="px-2 py-1.5 text-xs text-black/40">未找到匹配的礼物（可直接使用输入的名称）</div>
                                      )}
                                    </div>
                                  )}
                                </div>
                                {/* gift_id */}
                                <input
                                  type="number"
                                  value={gift.gift_id || ""}
                                  onChange={(e) => updateBlindBoxGift(realIndex, vIdx, giftIndex, { gift_id: Number(e.target.value) || 0 })}
                                  placeholder="gift_id"
                                  className="w-[68px] rounded border border-black/10 px-1.5 py-1 text-xs focus:outline-none focus:border-black/30 shrink-0"
                                />
                                {/* 价格 */}
                                <div className="flex items-center gap-0.5 shrink-0">
                                  <input
                                    type="number"
                                    value={gift.price || ""}
                                    onChange={(e) => updateBlindBoxGift(realIndex, vIdx, giftIndex, { price: Number(e.target.value) || 0 })}
                                    placeholder="价格"
                                    className="w-[58px] rounded border border-black/10 px-1.5 py-1 text-xs focus:outline-none focus:border-black/30"
                                  />
                                  <span className="text-[10px] text-black/40">电池</span>
                                </div>
                                {/* 奖励勾选 */}
                                <label className="flex items-center gap-1 shrink-0" title="额外奖励礼物：只计价值，不计抽数与成本">
                                  <input
                                    type="checkbox"
                                    checked={!!gift.is_reward}
                                    onChange={(e) => updateBlindBoxGift(realIndex, vIdx, giftIndex, { is_reward: e.target.checked })}
                                    className="w-3.5 h-3.5 accent-[#00a1d6]"
                                  />
                                  <span className="text-[10px] text-black/50">奖励</span>
                                </label>
                                <button
                                  onClick={() => removeBlindBoxGift(realIndex, vIdx, giftIndex)}
                                  className="text-xs text-[#e74c3c] hover:underline shrink-0"
                                  title="删除该礼物"
                                >×</button>
                              </div>
                            ))}
                            <button onClick={() => addBlindBoxGift(realIndex, vIdx)} className="text-xs text-[#00a1d6] hover:underline">+ 添加礼物</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
              {/* 图标链接编辑弹窗（点击图标弹出） */}
              {iconEditor && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30" onClick={() => setIconEditor(null)}>
                  <div className="w-[min(90vw,420px)] rounded-xl bg-white p-2 shadow-xl space-y-1.5" onClick={(e) => e.stopPropagation()}>
                    <h4 className="text-xs font-semibold">{iconEditor.title}</h4>
                    <input
                      autoFocus
                      type="text"
                      value={iconEditor.value}
                      onChange={(e) => setIconEditor({ ...iconEditor, value: e.target.value })}
                      placeholder="图标链接（留空则不显示）"
                      className="w-full rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
                    />
                    <div className="flex justify-end gap-3">
                      <button onClick={() => setIconEditor(null)} className="text-xs text-black/50 hover:underline">取消</button>
                      <button
                        onClick={() => { iconEditor.apply(iconEditor.value.trim()); setIconEditor(null); }}
                        className="text-xs text-[#00a1d6] hover:underline"
                      >确定</button>
                    </div>
                  </div>
                </div>
              )}
            </ConfigCard>

            {/* Synthesis activities */}
            <ConfigCard
              title="合成活动盈亏配置"
              collapsed={synthesisCollapsed}
              onToggle={() => setSynthesisCollapsed((v) => !v)}
              onSave={() => saveSection("synthesis", ["synthesis_activities"])}
              saved={savedSection === "synthesis"}
            >
              <div className="flex items-center justify-between">
                <button onClick={addActivity} className="text-xs text-[#00a1d6] hover:underline">+ 添加活动</button>
              </div>
              <p className="text-[10px] text-black/40">勾选 = 在页面上展示该活动</p>
              <p className="text-[10px] text-black/40">起止时间可选，不填则使用全部消费记录；材料抽取记录在 [起, 止] 内，产物送出记录截止到「止 + 49 小时」（48h 送出窗口 + 1h 容错）。产物为合成的礼物（包裹/送出记录），素材为抽取时的花费记录，素材总花费自动汇总，无需与产物一一对应。起止只填日期，开始=0点、结束=24点。</p>
              <div className="space-y-1.5">
                {config.synthesis_activities.map((act, i) => (
                  <div key={i} className={`rounded-lg border border-black/10 p-1.5 space-y-1 ${act.active === false ? "opacity-50" : ""}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="flex flex-col shrink-0">
                        <button
                          onClick={() => moveActivity(i, -1)}
                          disabled={i === 0}
                          className="admin-move-btn"
                          title="上移"
                        >▲</button>
                        <button
                          onClick={() => moveActivity(i, 1)}
                          disabled={i === config.synthesis_activities.length - 1}
                          className="admin-move-btn"
                          title="下移"
                        >▼</button>
                      </div>
                      <input
                        type="checkbox"
                        checked={act.active !== false}
                        onChange={() => toggleActivityActive(i)}
                        className="w-3.5 h-3.5 accent-[#00a1d6] shrink-0"
                        title="勾选为展示活动"
                      />
                      <input
                        type="text"
                        value={act.name ?? ""}
                        onChange={(e) => updateActivity(i, "name", e.target.value)}
                        placeholder="活动名称"
                        className="flex-1 min-w-[120px] rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                      />
                      <button onClick={() => removeActivity(i)} className="text-xs text-[#e74c3c] hover:underline ml-auto">删除</button>
                    </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <label className="flex items-center gap-1 text-[10px] text-black/50 shrink-0">
                            <span>起</span>
                            <input
                              type="date"
                              value={tsToDateInput(act.start_time)}
                              onChange={(e) => updateActivity(i, "start_time", dateStartToTs(e.target.value))}
                              className="rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                            />
                          </label>
                          <label className="flex items-center gap-1 text-[10px] text-black/50 shrink-0">
                            <span>止</span>
                            <input
                              type="date"
                              value={tsToDateInput(act.end_time)}
                              onChange={(e) => updateActivity(i, "end_time", dateEndToTs(e.target.value))}
                              className="rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                            />
                          </label>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                        {/* 产物配置 */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-medium text-black/60">产物</span>
                            <button onClick={() => addActivityProduct(i)} className="text-[10px] text-[#00a1d6] hover:underline">+ 添加产物</button>
                          </div>
                          {(act.products || []).length === 0 && (
                            <p className="text-[10px] text-black/30">暂无产物，添加合成的礼物名称</p>
                          )}
                          {(act.products || []).map((pname, pi) => (
                            <div key={pi} className="flex items-center gap-1.5">
                              <div className="relative flex-1 min-w-[90px]">
                                <input
                                  type="text"
                                  value={pname}
                                  onChange={(e) => {
                                    updateActivityProduct(i, pi, e.target.value);
                                    setProductSearch({ act: i, product: pi });
                                  }}
                                  onFocus={() => setProductSearch({ act: i, product: pi })}
                                  onBlur={() => setTimeout(() => setProductSearch(null), 200)}
                                  placeholder="产物礼物名称（从礼物列表选择）"
                                  className="w-full rounded border border-black/10 px-2 py-1 text-[11px] focus:outline-none focus:border-black/30"
                                />
                                {productSearch && productSearch.act === i && productSearch.product === pi && pname.trim() && (
                                  <div className="absolute z-10 mt-1 w-full rounded-lg border border-black/10 bg-white shadow-lg max-h-40 overflow-y-auto">
                                    {searchGiftsByName(pname).length > 0 ? (
                                      searchGiftsByName(pname).map((g) => (
                                        <button
                                          key={g.id}
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            selectGiftForProduct(i, pi, g.name);
                                          }}
                                          className="flex items-center gap-2 w-full px-2 py-1.5 text-left hover:bg-black/5 text-[11px]"
                                        >
                                          {g.img && <img src={g.img} alt="" className="w-5 h-5 rounded shrink-0" />}
                                          <span className="truncate">{g.name}</span>
                                          <span className="ml-auto text-black/40 shrink-0">id:{g.id}</span>
                                        </button>
                                      ))
                                    ) : (
                                      <div className="px-2 py-1.5 text-[11px] text-black/40">未找到匹配的礼物</div>
                                    )}
                                  </div>
                                )}
                              </div>
                              <button onClick={() => removeActivityProduct(i, pi)} className="text-[11px] text-[#e74c3c] hover:underline shrink-0">×</button>
                            </div>
                          ))}
                        </div>
                        {/* 素材配置 */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-medium text-black/60">素材</span>
                            <button onClick={() => addActivityMaterial(i)} className="text-[10px] text-[#00a1d6] hover:underline">+ 添加素材</button>
                          </div>
                          {(act.materials || []).length === 0 && (
                            <p className="text-[10px] text-black/30">暂无素材，添加抽取材料名称（同类可只填一个）</p>
                          )}
                          {(act.materials || []).map((mname, mi) => (
                            <div key={mi} className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={mname}
                                onChange={(e) => updateActivityMaterial(i, mi, e.target.value)}
                                placeholder="素材礼物名称"
                                className="flex-1 min-w-[90px] rounded border border-black/10 px-2 py-1 text-[11px] focus:outline-none focus:border-black/30"
                              />
                              <button onClick={() => removeActivityMaterial(i, mi)} className="text-[11px] text-[#e74c3c] hover:underline shrink-0">×</button>
                            </div>
                          ))}
                        </div>
                        </div>
                  </div>
                ))}
              </div>
            </ConfigCard>

            {/* 红包礼物列表（管理员手动维护） */}
            <ConfigCard
              title="红包礼物列表"
              collapsed={redPocketCollapsed}
              onToggle={() => setRedPocketCollapsed((v) => !v)}
              onSave={() => saveSection("red-pocket", ["red_pocket_gifts"])}
              saved={savedSection === "red-pocket"}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-[10px] text-black/40 flex-1">
                  用于标记消费记录中的红包礼物：计算合成盈亏时会扣除这些礼物，「其他」页也按此列表统计天选/红包礼物。
                  匹配时同时按礼物名称（覆盖该礼物的全部 gift_id，无需逐个添加包裹版/正常版 id）与 gift_id 生效。
                  B站已无稳定接口获取新红包礼物，因此由管理员在此手动维护；客户端会从服务器读取这份列表。
                </p>
                <button onClick={addRedPocketGift} className="text-xs text-[#00a1d6] hover:underline shrink-0">+ 添加礼物</button>
              </div>
              {(config.red_pocket_gifts ?? []).length === 0 && (
                <p className="text-[10px] text-black/30">暂无红包礼物，点击「添加礼物」后输入名称搜索选择</p>
              )}
              <div className="space-y-1">
                {(config.red_pocket_gifts ?? []).map((gift, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-[100px]">
                      <input
                        type="text"
                        value={gift.name}
                        onChange={(e) => {
                          updateRedPocketGift(i, { name: e.target.value });
                          setRedPocketGiftSearch(i);
                        }}
                        onFocus={() => setRedPocketGiftSearch(i)}
                        onBlur={() => setTimeout(() => setRedPocketGiftSearch(null), 200)}
                        placeholder="礼物名称（输入后选择候选）"
                        className="w-full rounded border border-black/10 px-2 py-1 text-[11px] focus:outline-none focus:border-black/30"
                      />
                      {redPocketGiftSearch === i && gift.name.trim() && (
                        <div className="absolute z-10 mt-1 w-full rounded-lg border border-black/10 bg-white shadow-lg max-h-40 overflow-y-auto">
                          {searchGiftsByName(gift.name).length > 0 ? (
                            searchGiftsByName(gift.name).map((g) => (
                              <button
                                key={g.id}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  selectRedPocketGift(i, g);
                                }}
                                className="flex items-center gap-2 w-full px-2 py-1.5 text-left hover:bg-black/5 text-[11px]"
                              >
                                {g.img && <img src={g.img} alt="" className="w-5 h-5 rounded shrink-0" />}
                                <span className="truncate">{g.name}</span>
                                <span className="ml-auto text-black/40 shrink-0">id:{g.id}</span>
                              </button>
                            ))
                          ) : (
                            <div className="px-2 py-1.5 text-[11px] text-black/40">未找到匹配的礼物</div>
                          )}
                        </div>
                      )}
                    </div>
                    <input
                      type="number"
                      value={gift.id || ""}
                      onChange={(e) => updateRedPocketGift(i, { id: Number(e.target.value) || 0 })}
                      placeholder="gift_id"
                      className="w-[80px] rounded border border-black/10 px-1.5 py-1 text-[11px] focus:outline-none focus:border-black/30 shrink-0"
                    />
                    <button onClick={() => removeRedPocketGift(i)} className="text-[11px] text-[#e74c3c] hover:underline shrink-0">×</button>
                  </div>
                ))}
              </div>
            </ConfigCard>

            {/* 模拟器活动配置（玩法可热更新） */}
            {/* 模拟器活动配置（仅外部模拟器网页） */}
            <ConfigCard
              title="模拟器活动配置（外部网页）"
              collapsed={simulatorCollapsed}
              onToggle={() => setSimulatorCollapsed((v) => !v)}
              onSave={() => saveSection("simulator", ["simulator_activities"])}
              saved={savedSection === "simulator"}
            >
              <div className="flex items-center justify-between">
                <button onClick={addSimulatorActivity} className="text-xs text-[#00a1d6] hover:underline">+ 添加活动</button>
              </div>
              <p className="text-[10px] text-black/40">
                模拟器页面活动入口，只引用别人做好的模拟器网页：填写活动 ID、入口图片和网址即可。
                勾选前面的复选框即在模拟器显示入口卡片；全部未勾选则模拟器不显示活动入口。
                「分类」决定活动在「所有模拟器」里归到工坊还是盲盒；勾选「首页显示」会在 /moniqi 首页直接展示可玩窗口，
                勾选多个时按本列表从上到下的顺序排列（新活动加在最上方，即最新在前）。
              </p>
              <div className="space-y-1.5">
                {config.simulator_activities.map((act, i) => (
                  <div key={i} className={`rounded-lg border border-black/10 p-1.5 space-y-1 ${!act.enabled ? "opacity-50" : ""}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="checkbox"
                        checked={act.enabled}
                        onChange={(e) => updateSimulatorActivity(i, "enabled", e.target.checked)}
                        className="w-3.5 h-3.5 accent-[#00a1d6] shrink-0"
                        title="勾选为展示活动"
                      />
                      <input
                        type="text"
                        value={act.title}
                        onChange={(e) => updateSimulatorActivity(i, "title", e.target.value)}
                        placeholder="活动名称（如：玲珑宝斋）"
                        className="flex-1 min-w-[120px] rounded border border-black/10 px-2 py-1 text-xs focus:outline-none focus:border-black/30"
                      />
                      <button onClick={() => removeSimulatorActivity(i)} className="text-xs text-[#e74c3c] hover:underline ml-auto">删除</button>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[10px] text-black/50 shrink-0">分类</span>
                      <div className="flex rounded-full border border-black/10 p-0.5">
                        {([
                          { key: "workshop", label: "工坊" },
                          { key: "blindbox", label: "盲盒" },
                        ] as const).map((opt) => (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => updateSimulatorActivity(i, "category", opt.key)}
                            className={`rounded-full px-2.5 py-0.5 text-[10px] transition-colors ${
                              act.category === opt.key ? "bg-[#00a1d6] text-white" : "text-black/50 hover:text-black/80"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <label className="flex items-center gap-1 text-[10px] text-black/50 shrink-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={act.homeVisible}
                          onChange={(e) => updateSimulatorActivity(i, "homeVisible", e.target.checked)}
                          className="w-3 h-3 accent-[#00a1d6]"
                        />
                        首页显示
                      </label>
                    </div>
                    <div className="space-y-1.5">
                      <label className="block">
                        <span className="text-[10px] text-black/50">活动 ID（唯一，留空默认用活动名称，支持中文）</span>
                        <input
                          type="text"
                          value={act.id}
                          onChange={(e) => updateSimulatorActivity(i, "id", e.target.value)}
                          placeholder="linglong-baozhai"
                          className="w-full rounded border border-black/10 px-2 py-1 text-[11px] focus:outline-none focus:border-black/30"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[10px] text-black/50">入口卡片图片 URL</span>
                        <input
                          type="text"
                          value={act.entryImage}
                          onChange={(e) => updateSimulatorActivity(i, "entryImage", e.target.value)}
                          placeholder="https://..."
                          className="w-full rounded border border-black/10 px-2 py-1 text-[11px] focus:outline-none focus:border-black/30"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[10px] text-black/50">外部模拟器网址</span>
                        <input
                          type="text"
                          value={act.urlTemplate}
                          onChange={(e) => updateSimulatorActivity(i, "urlTemplate", e.target.value)}
                          placeholder="https://www.example.com/share/..."
                          className="w-full rounded border border-black/10 px-2 py-1 text-[11px] focus:outline-none focus:border-black/30"
                        />
                      </label>
                      <p className="text-[10px] text-black/30">
                        直接加载该第三方网页，不注入 mock、不拦截接口；点击卡片即在同一页面内打开活动。
                      </p>
                    </div>
                  </div>
                ))}
                {config.simulator_activities.length === 0 && (
                  <p className="text-[10px] text-black/30">暂无活动配置，点击"+ 添加活动"新增</p>
                )}
              </div>
            </ConfigCard>

            {/* 黑抽（真实合成活动）URL 配置 */}
            <ConfigCard
              title="黑抽（真实合成活动）页面 URL"
              collapsed={blackdrawCollapsed}
              onToggle={() => setBlackdrawCollapsed((v) => !v)}
              onSave={() => saveSection("blackdraw", ["real_activity_url"])}
              saved={savedSection === "blackdraw"}
            >
              <p className="text-[10px] text-black/40">
                填写 B站 真实合成活动页面 URL 模板，使用 {'{room_id}'} 和 {'{uid}'} 作为占位符（{'{room_id}'}=直播间号、{'{uid}'}=用户UID）；留空则"黑抽"卡片变灰不可点击。例如：https://live.bilibili.com/activity/...?room_id={'{room_id}'}&uid={'{uid}'}#/play?config_id=...
              </p>
              <textarea
                value={config.real_activity_url}
                onChange={(e) => setConfig({ ...config, real_activity_url: toActivityUrlTemplate(e.target.value) })}
                placeholder="粘贴活动 URL 模板"
                rows={Math.max(1, Math.ceil((config.real_activity_url?.length ?? 0) / 80))}
                className="w-full resize-y rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
              />
              {config.real_activity_url && (
                <p className="text-[10px] text-[#2ecc71]">✓ 已配置，黑抽入口可用</p>
              )}
              {!config.real_activity_url && (
                <p className="text-[10px] text-black/40">⚠ 未配置，首页"黑抽"卡片将变灰不可点击</p>
              )}
            </ConfigCard>

            {/* 推荐主播管理 */}
            <ConfigCard
              title="推荐主播配置"
              collapsed={recommendedCollapsed}
              onToggle={() => setRecommendedCollapsed((v) => !v)}
              onSave={() => saveSection("recommended", ["recommended_anchors"])}
              saved={savedSection === "recommended"}
            >
              <p className="text-[10px] text-black/40">勾选 = 在帮助页「主播推荐」卡片中显示；顺序决定页面展示顺序</p>
              {/* 添加主播 */}
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={newAnchorUid}
                  onChange={(e) => setNewAnchorUid(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && newAnchorUid.trim() && !addingAnchor) addRecommendedAnchor(); }}
                  placeholder="输入主播UID"
                  className="flex-1 rounded border border-black/10 px-2 py-1.5 text-xs focus:outline-none focus:border-black/30"
                />
                <button
                  onClick={addRecommendedAnchor}
                  disabled={addingAnchor || !newAnchorUid.trim()}
                  className="rounded-lg bg-[#00a1d6] px-3 py-1.5 text-xs text-white font-medium hover:opacity-90 transition disabled:opacity-50"
                >
                  {addingAnchor ? "查询中..." : "+ 添加主播"}
                </button>
              </div>
              {/* 主播列表 */}
              <div className="space-y-1">
                {config.recommended_anchors.length === 0 ? (
                  <p className="text-[10px] text-black/30 py-3 text-center">暂无推荐主播，在上方输入UID添加</p>
                ) : (
                  [...config.recommended_anchors]
                    .sort((a, b) => a.order - b.order)
                    .map((anchor, index) => (
                      <div
                        key={anchor.uid}
                        className={`rounded-lg border border-black/10 p-1.5 ${!anchor.visible ? "opacity-50" : ""}`}
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          {/* 上下移动按钮 */}
                          <div className="flex flex-col shrink-0">
                            <button
                              onClick={() => moveRecommendedAnchor(index, -1)}
                              disabled={index === 0}
                              className="admin-move-btn"
                              title="上移"
                            >▲</button>
                            <button
                              onClick={() => moveRecommendedAnchor(index, 1)}
                              disabled={index === config.recommended_anchors.length - 1}
                              className="admin-move-btn"
                              title="下移"
                            >▼</button>
                          </div>
                          {/* 复选框 */}
                          <input
                            type="checkbox"
                            checked={anchor.visible}
                            onChange={() => toggleAnchorVisible(anchor.uid)}
                            className="w-3.5 h-3.5 accent-[#00a1d6] shrink-0"
                            title="勾选后在帮助页显示"
                          />
                          {/* 头像 */}
                          {anchor.face ? (
                            <img src={fixImageUrl(anchor.face)} alt="" className="w-8 h-8 rounded-full flex-shrink-0 bg-black/5" />
                          ) : (
                            <div className="w-8 h-8 rounded-full flex-shrink-0 bg-black/5 flex items-center justify-center text-xs text-black/30">👤</div>
                          )}
                          {/* 昵称+UID+房间号 */}
                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-medium truncate">{anchor.uname}</div>
                            <div className="text-[10px] text-black/35">UID {anchor.uid} · 房间 {anchor.room_id || "未知"}</div>
                          </div>
                          {/* 删除按钮 */}
                          <button
                            onClick={() => removeRecommendedAnchor(anchor.uid)}
                            className="text-xs text-[#e74c3c] hover:underline shrink-0"
                          >删除</button>
                        </div>
                      </div>
                    ))
                )}
              </div>
            </ConfigCard>

            {/* 收发医药费（/120 微信群配置） */}
            <ConfigCard
              title="收发医药费（/120 微信群配置）"
              collapsed={feeGroupsCollapsed}
              onToggle={() => setFeeGroupsCollapsed((v) => !v)}
              onSave={saveMedicalFeeGroups}
              saved={feeGroupsSaved}
            >
              {!feeGroups ? (
                <p className="text-[10px] text-black/30">加载中…</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-black/10 bg-black/[0.02] px-2 py-1.5">
                    <span className="text-[11px] text-black/50">
                      群名与截图用于 /120「收发医药费」页；主播自行登记所在群，按顺序编号配色
                    </span>
                    <a
                      href={pageUrl("/120")}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto rounded bg-[#00a1d6] px-2 py-0.5 text-[10px] text-white hover:opacity-90"
                    >
                      打开 /120 ↗
                    </a>
                  </div>

                  {feeGroups.length === 0 && (
                    <p className="rounded-lg border border-dashed border-black/10 px-2 py-3 text-center text-[10px] text-black/35">
                      还没有配置微信群，点击下方「添加微信群」
                    </p>
                  )}

                  {feeGroups.map((g, i) => (
                    <div
                      key={`${g.id}-${i}`}
                      className="flex flex-wrap items-center gap-1.5 rounded-lg border border-black/10 bg-white px-1.5 py-1.5"
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black text-[10px] font-semibold text-white">
                        {i + 1}
                      </span>
                      <input
                        value={g.name}
                        onChange={(e) =>
                          setFeeGroups((prev) =>
                            prev ? prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) : prev,
                          )
                        }
                        placeholder="微信群名称"
                        className="min-w-0 flex-1 rounded border border-black/10 px-2 py-1 text-[11px] outline-none focus:border-[#00a1d6]"
                      />
                      <span className="shrink-0 rounded bg-black/[0.04] px-1.5 py-0.5 text-[9px] text-black/40">
                        {g.memberCount ?? 0} 人已登记
                      </span>
                      {g.image ? (
                        <a
                          href={g.image}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0"
                          title="查看群截图"
                        >
                          <img src={g.image} alt="" className="h-8 w-8 rounded object-cover" />
                        </a>
                      ) : (
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-dashed border-black/15 text-[9px] text-black/30">
                          无图
                        </span>
                      )}
                      <label className="shrink-0 cursor-pointer rounded border border-black/10 bg-white px-2 py-1 text-[10px] text-black/55 hover:border-black/30">
                        {feeGroupUploading === i ? "上传中…" : g.image ? "换截图" : "上传截图"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          className="hidden"
                          disabled={feeGroupUploading !== null}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file) void uploadFeeGroupImage(i, file);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setFeeGroups((prev) => (prev ? prev.filter((_, j) => j !== i) : prev))
                        }
                        className="shrink-0 rounded border border-red-200 px-2 py-1 text-[10px] text-red-500 hover:bg-red-50"
                      >
                        删除
                      </button>
                    </div>
                  ))}

                  {feeGroups.length < 50 && (
                    <button
                      type="button"
                      onClick={addMedicalFeeGroup}
                      className="w-full rounded-lg border border-dashed border-black/20 py-1.5 text-[10px] text-black/45 hover:border-black/40 hover:text-black/70"
                    >
                      + 添加微信群（最多 50 个）
                    </button>
                  )}

                  <p className="text-[10px] leading-4 text-black/35">
                    截图上传后记得点「保存配置」；群顺序即编号顺序，颜色随编号自动区分。
                    主播登记记录保存在服务器 .data/medical-fee，不随浏览器缓存丢失。
                  </p>
                </>
              )}
            </ConfigCard>

            {/* 备用药：/120 多人 PK 安慰抽奖 */}
            <ConfigCard
              title="备用药（/120 多人 PK 安慰抽奖）"
              collapsed={microLightCollapsed}
              onToggle={() => setMicroLightCollapsed((v) => !v)}
              onSave={saveMicroLight}
              saved={microLightSaved}
            >
              {!microLight ? (
                <p className="text-[10px] text-black/30">加载中…</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-black/10 bg-black/[0.02] px-2 py-1.5">
                    <label className="flex items-center gap-1.5 text-[11px] font-medium">
                      <input
                        type="checkbox"
                        checked={microLight.enabled}
                        onChange={(e) => setMicroLight({ ...microLight, enabled: e.target.checked })}
                        className="w-3.5 h-3.5 accent-[#00a1d6]"
                      />
                      活动开启
                    </label>
                    <a
                      href={pageUrl("/120")}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto rounded bg-[#00a1d6] px-2 py-0.5 text-[10px] text-white hover:opacity-90"
                    >
                      打开 /120 ↗
                    </a>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                    {[
                      { label: "最短局时长(分钟)", key: "minPkMinutes" as const, step: 1 },
                      { label: "有效期(小时)", key: "drawWindowHours" as const, step: 1 },
                      { label: "每月中奖上限", key: "monthlyWinCap" as const, step: 1 },
                      { label: "本月奖金上限(电池)", key: "monthlyBatteryCap" as const, step: 100 },
                      { label: "流局阈值(票)", key: "voidScoreThreshold" as const, step: 100 },
                      { label: "中奖期望=第二名票数的1/", key: "votesPerBattery" as const, step: 1 },
                    ].map((f) => (
                      <label key={f.key} className="flex items-center gap-1.5 rounded border border-black/10 px-2 py-1">
                        <span className="shrink-0 text-[10px] text-black/50">{f.label}</span>
                        <input
                          type="number"
                          step={f.step}
                          value={microLight[f.key]}
                          onChange={(e) => setMicroLight({ ...microLight, [f.key]: Number(e.target.value) || 0 })}
                          className="min-w-0 flex-1 rounded border border-black/10 px-1 py-0.5 text-[11px]"
                        />
                      </label>
                    ))}
                  </div>
                  <p className="text-[10px] leading-4 text-black/40">
                    不再按名次/人数判定抽奖资格：只要不是流局（第 2 名票数低于「流局阈值」），该局所有主播都可以抽；流局记录与计划时长短于「最短局时长」的场次（如 10 分钟竞技局，可设为 10 纳入）在页面直接隐藏。有效期从 PK 开始时间起算。特别奖、安慰奖概率固定；8 个普通奖按该局第二名票数动态分配，期望值 = min(第二名票数, 5.5万) ÷ 中奖期望分母，取整数。本月累计中奖礼物价值超过「本月奖金上限」时活动会自动暂停（填 0 表示不限制）。
                  </p>

                  {/* 10 个奖品 */}
                  <div className="space-y-1">
                    {microLight.prizes
                      .map((p, i) => ({ p, i }))
                      .sort((a, b) => Number(a.p.kind === "special") - Number(b.p.kind === "special"))
                      .map(({ p, i }) => {
                      const label = p.kind === "special" ? "特别奖" : p.kind === "consolation" ? "安慰奖" : `普通奖 ${p.id.replace("p", "")}`;
                      const suggestions = microLightPrizeSearch === i ? searchGiftsByName(p.name) : [];
                      return (
                        <div key={p.id} className="rounded-lg border border-black/10 p-1.5 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                p.kind === "special"
                                  ? "bg-[#fff0f5] text-[#c05880]"
                                  : p.kind === "consolation"
                                    ? "bg-amber-50 text-amber-600"
                                    : "bg-black/[0.04] text-black/55"
                              }`}
                            >
                              {label}
                            </span>
                            {/* 礼物名称搜索 */}
                            <div className="relative min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                {p.img ? (
                                  <img src={fixImageUrl(p.img)} alt="" className="h-6 w-6 shrink-0 rounded object-contain" />
                                ) : (
                                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-black/[0.04] text-[10px] text-black/30">礼</span>
                                )}
                                <input
                                  value={p.name}
                                  onChange={(e) => {
                                    setMicroLightPrizeSearch(i);
                                    updateMicroLightPrize(i, { name: e.target.value, giftId: 0, img: undefined });
                                  }}
                                  onFocus={() => setMicroLightPrizeSearch(i)}
                                  onBlur={() => window.setTimeout(() => setMicroLightPrizeSearch((cur) => (cur === i ? null : cur)), 150)}
                                  placeholder="输入礼物名称搜索"
                                  className="min-w-0 flex-1 rounded border border-black/10 px-1.5 py-0.5 text-[11px]"
                                />
                              </div>
                              {suggestions.length > 0 && (
                                <div className="absolute left-0 right-0 top-full z-30 mt-0.5 overflow-hidden rounded-lg border border-black/10 bg-white shadow-lg">
                                  {suggestions.map((g) => (
                                    <button
                                      key={g.id}
                                      type="button"
                                      onClick={() => {
                                        updateMicroLightPrize(i, {
                                          name: g.name,
                                          giftId: g.id,
                                          img: g.img,
                                          battery: giftPriceCatalog[g.id] ?? p.battery,
                                        });
                                        setMicroLightPrizeSearch(null);
                                      }}
                                      className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-black/[0.04]"
                                    >
                                      <img src={fixImageUrl(g.img)} alt="" className="h-5 w-5 rounded object-contain" />
                                      <span className="truncate text-[11px]">{g.name}</span>
                                      <span className="ml-auto shrink-0 text-[10px] text-black/35">
                                        {giftPriceCatalog[g.id] ?? "-"} 电池
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <label className="flex items-center gap-1 text-[10px] text-black/45">
                              电池
                              <input
                                type="number"
                                value={p.battery}
                                onChange={(e) => updateMicroLightPrize(i, { battery: Number(e.target.value) || 0 })}
                                className="w-16 rounded border border-black/10 px-1 py-0.5 text-[11px]"
                              />
                            </label>
                            {p.kind === "normal" ? (
                              <span className="rounded bg-black/[0.03] px-1.5 py-0.5 text-[10px] text-black/40">概率动态计算</span>
                            ) : (
                              <label className="flex items-center gap-1 text-[10px] text-black/45">
                                固定概率
                                <input
                                  type="number"
                                  step={0.01}
                                  min={0}
                                  value={Math.round(p.prob * 10000) / 100}
                                  onChange={(e) => updateMicroLightPrize(i, { prob: Math.max(0, Number(e.target.value) || 0) / 100 })}
                                  className="w-16 rounded border border-black/10 px-1 py-0.5 text-[11px]"
                                />
                                %{p.kind === "special" ? "（稀有奖建议 ≤1%）" : ""}
                              </label>
                            )}
                            <input
                              value={p.text}
                              onChange={(e) => updateMicroLightPrize(i, { text: e.target.value })}
                              placeholder="中奖词"
                              className="min-w-[140px] flex-1 rounded border border-black/10 px-1.5 py-0.5 text-[11px]"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 本月药神 */}
                  <div className="rounded-lg border border-black/10 p-1.5 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-medium">本月药神</span>
                      <span className="text-[10px] text-black/35">昵称与头像按 UID 自动获取</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        value={microLightSponsorUid}
                        onChange={(e) => setMicroLightSponsorUid(e.target.value.replace(/[^\d]/g, ""))}
                        placeholder="输入 UID"
                        className="min-w-0 flex-1 rounded border border-black/10 px-1.5 py-1 text-[11px]"
                      />
                      <button
                        onClick={addMicroLightSponsor}
                        disabled={microLightSponsorQuerying || !microLightSponsorUid.trim()}
                        className="shrink-0 rounded bg-[#00a1d6] px-2 py-1 text-[10px] text-white disabled:opacity-40"
                      >
                        {microLightSponsorQuerying ? "查询中…" : "+ 添加"}
                      </button>
                    </div>
                    {microLight.sponsors.length === 0 ? (
                      <p className="py-1 text-[10px] text-black/30">暂无赞助者</p>
                    ) : (
                      <div className="space-y-1">
                        {microLight.sponsors.map((s, i) => (
                          <div key={`${s.uid}-${i}`} className="flex items-center gap-1.5">
                            {s.face ? (
                              <img src={fixImageUrl(s.face)} alt="" className="h-6 w-6 shrink-0 rounded-full object-cover" />
                            ) : (
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-black/5 text-[10px] text-black/30">人</span>
                            )}
                            <span className="shrink-0 text-[11px] font-medium">{s.uname}</span>
                            <input
                              value={s.note ?? ""}
                              onChange={(e) => {
                                const sponsors = microLight.sponsors.map((x, idx) => (idx === i ? { ...x, note: e.target.value } : x));
                                setMicroLight({ ...microLight, sponsors });
                              }}
                              placeholder="备注（如：赞助特别奖）"
                              className="min-w-0 flex-1 rounded border border-black/10 px-1.5 py-0.5 text-[10px]"
                            />
                            <button
                              onClick={() =>
                                setMicroLight({ ...microLight, sponsors: microLight.sponsors.filter((_, idx) => idx !== i) })
                              }
                              className="shrink-0 text-[10px] text-[#e74c3c] hover:underline"
                            >
                              删除
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 抽奖记录与结算 */}
                  <div className="rounded-lg border border-black/10 p-1.5 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-medium">抽奖记录</span>
                      <select
                        value={microLightDrawMonth}
                        onChange={(e) => {
                          setMicroLightDrawMonth(e.target.value);
                          setExpandedDrawUids(new Set());
                        }}
                        className="rounded border border-black/10 px-1.5 py-0.5 text-[10px]"
                      >
                        <option value="">全部月份</option>
                        {Array.from(new Set(microLightDraws.map((d) => d.month))).sort().reverse().map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                      <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                        {microLightDrawMonth || "全部月份"} 累计奖金{" "}
                        {microLightDraws
                          .filter(
                            (d) =>
                              (microLightDrawMonth ? d.month === microLightDrawMonth : true) &&
                              d.status !== "void" &&
                              d.prizeKind !== "none",
                          )
                          .reduce((sum, d) => sum + (Number(d.battery) || 0), 0)}{" "}
                        电池
                      </span>
                      <span className="text-[10px] text-black/40">
                        共 {microLightDraws.filter((d) => (microLightDrawMonth ? d.month === microLightDrawMonth : true)).length} 条
                        · 待发放 {microLightDraws.filter((d) => d.status === "pending").length}
                        · 已发放 {microLightDraws.filter((d) => d.status === "granted").length}
                      </span>
                      <button
                        onClick={() => void refreshMicroLightDraws()}
                        disabled={microLightRefreshing}
                        className="ml-auto flex items-center gap-1 rounded border border-black/10 px-2 py-0.5 text-[10px] text-black/50 transition hover:border-black/25 active:scale-90 disabled:opacity-60"
                      >
                        <svg
                          className={`h-3 w-3 ${microLightRefreshing ? "animate-spin" : ""}`}
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12a8 8 0 10-2.5 5.8M20 4v5h-5" />
                        </svg>
                        {microLightRefreshing ? "刷新中" : "刷新"}
                      </button>
                    </div>
                    {microLightDrawGroups.length === 0 ? (
                      <p className="py-1 text-[10px] text-black/30">暂无抽奖记录</p>
                    ) : (
                      <div className="max-h-72 space-y-1 overflow-y-auto pr-0.5">
                        {microLightDrawGroups.map((g) => {
                          const open = expandedDrawUids.has(g.uid);
                          return (
                            <div key={g.uid} className="rounded border border-black/10">
                              <div className="flex items-center gap-1.5 p-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDrawUids((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(g.uid)) next.delete(g.uid);
                                      else next.add(g.uid);
                                      return next;
                                    })
                                  }
                                  title={open ? "收起" : "展开"}
                                  aria-expanded={open}
                                  className="shrink-0 rounded p-0.5 text-black/40 transition hover:bg-black/5"
                                >
                                  <svg className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9 5l7 7-7 7" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void openMicroLightRoom(g.uid, g.roomId)}
                                  title={`打开 ${g.uname || g.uid} 的直播间`}
                                  className="shrink-0 transition hover:opacity-80 active:scale-95"
                                >
                                  {g.face ? (
                                    <img src={fixImageUrl(g.face)} alt="" className="h-6 w-6 rounded-full object-cover" />
                                  ) : (
                                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-black/5 text-[10px] text-black/30">人</span>
                                  )}
                                </button>
                                <div className="min-w-0 flex-1">
                                  <div className="flex min-w-0 items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void openMicroLightRoom(g.uid, g.roomId)}
                                      title={`打开 ${g.uname || g.uid} 的直播间`}
                                      className="truncate text-left text-[11px] font-medium transition hover:text-[#00a1d6]"
                                    >
                                      {g.uname || `UID ${g.uid}`}
                                    </button>
                                    <span className="shrink-0 text-[9px] text-black/35">{g.draws.length} 条</span>
                                  </div>
                                  <div className="truncate text-[10px] text-black/50">{summarizeDrawPrizes(g.draws)}</div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDrawUids((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(g.uid)) next.delete(g.uid);
                                      else next.add(g.uid);
                                      return next;
                                    })
                                  }
                                  className="shrink-0 text-[9px] text-black/40 transition hover:text-black/70"
                                >
                                  {open ? "收起" : "展开"}
                                </button>
                              </div>
                              {open && (
                                <div className="space-y-1 border-t border-black/10 bg-black/[0.015] p-1.5">
                                  {g.draws.map((d) => (
                                    <div key={d.id} className="rounded border border-black/10 bg-white p-1.5">
                                      <div className="flex items-center gap-1.5">
                                        <div className="min-w-0 flex-1">
                                          <div className="flex min-w-0 items-center gap-1">
                                            <span className="shrink-0 text-[11px] font-normal text-black/60">
                                              {d.prizeKind === "none" ? "未中奖" : d.prizeName}
                                            </span>
                                            <span className="truncate text-[9px] text-black/35">
                                              {d.prizeImg && (
                                                <img src={fixImageUrl(d.prizeImg)} alt="" className="mr-1 inline h-4 w-4 object-contain align-text-bottom" />
                                              )}
                                            </span>
                                          </div>
                                          <div className="text-[9px] text-black/35">
                                            PK {d.pkId} · {d.month} · 第 {d.rank}/{d.participants} 名 · 票数 {d.votes} · 抽于 {d.drawnAt.slice(5, 16).replace("T", " ")}
                                          </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-0.5">
                                          {([["pending", "待发放"], ["granted", "已发放"], ["reset", "重抽"], ["void", "废弃"]] as const).map(([st, txt]) => (
                                            <button
                                              key={st}
                                              onClick={() => void updateMicroLightStatus(d.id, st)}
                                              disabled={microLightStatusSaving === d.id || d.status === st}
                                              className={`rounded px-1.5 py-0.5 text-[9px] border transition ${
                                                d.status === st
                                                  ? "border-[#00a1d6] bg-[#00a1d6]/10 text-[#00a1d6]"
                                                  : "border-black/10 text-black/45 hover:border-black/25 disabled:opacity-40"
                                              }`}
                                            >
                                              {txt}
                                            </button>
                                          ))}
                                          {microLightStatusSaving === d.id && <span className="text-[9px] text-black/30">…</span>}
                                        </div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </ConfigCard>
          </div>
        )}

        {/* 抽奖记录（页面左下方） */}
        <div className="rounded-xl border border-black/10 bg-white/80 p-2">
          <div className="flex items-center justify-between mb-1.5">
            <h2 className="text-sm font-bold">抽奖记录</h2>
            <span className="text-[10px] text-black/40">
              共 {lotteryRecords.length} 次
              {lotteryRecords.some((r) => r.won) && (
                <span className="ml-1 text-[#f59e0b]">· 中奖 {lotteryRecords.filter((r) => r.won).length} 次</span>
              )}
            </span>
          </div>

          {/* 概率设置：格式 1/n，改后所有平台立即生效 + 抽奖活动开关 */}
          <div className="flex items-center gap-2 mb-1.5 rounded-lg border border-black/10 bg-black/[0.02] px-2 py-1">
            <span className="text-[11px] text-black/50 flex-shrink-0">中奖概率</span>
            <span className="text-[11px] text-black/70 flex-shrink-0">1/</span>
            <input
              value={lotteryDenomInput}
              onChange={(e) => setLotteryDenomInput(e.target.value.replace(/[^\d]/g, ""))}
              placeholder="20"
              inputMode="numeric"
              className="w-16 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/80 outline-none focus:border-[#00a1d6]"
            />
            <button
              onClick={saveLotteryConfig}
              disabled={lotterySavingConfig || lotteryDenomInput === String(lotteryOddsDenom)}
              className="ml-auto rounded bg-[#00a1d6] px-3 py-1 text-[11px] text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
            >
              {lotterySavingConfig ? "保存中…" : "保存概率"}
            </button>
            <button
              onClick={cycleLotteryMode}
              disabled={lotteryToggling}
              title="点击循环切换状态：全部开放 → 已暂停 → 仅主播"
              className={`flex-shrink-0 rounded px-3 py-1 text-[11px] font-medium border transition ${
                lotteryMode === "all"
                  ? "border-green-200 bg-green-50 text-green-600 hover:bg-green-100"
                  : lotteryMode === "paused"
                    ? "border-[#e74c3c]/40 bg-[#fdf0ef] text-[#e74c3c] hover:bg-[#fde3e0]"
                    : "border-[#00a1d6]/40 bg-[#eef7fc] text-[#0088b8] hover:bg-[#e0f1fa]"
              } disabled:opacity-50`}
            >
              {lotteryToggling
                ? "切换中…"
                : lotteryMode === "all"
                  ? "● 抽奖中"
                  : lotteryMode === "paused"
                    ? "■ 已暂停"
                    : "◆ 仅主播"}
            </button>
          </div>

          {lotteryRecords.length === 0 ? (
            <p className="text-xs text-black/30 py-3 text-center">暂无抽奖记录</p>
          ) : lotteryRecords.every((rec) => !rec.won) ? (
            <p className="text-xs text-black/30 py-3 text-center">暂无中奖记录</p>
          ) : (
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
              {/* 只渲染中奖记录（未中奖记录量大时避免渲染卡顿，头部统计仍显示完整数量） */}
              {lotteryRecords.filter((rec) => rec.won).map((rec) => (
                <div
                  key={`${rec.mid}_${rec.drawnAt}`}
                  className="flex items-center gap-2 rounded-lg border px-2 py-1 border-[#f59e0b]/40 bg-gradient-to-r from-[#fef3c7]/70 to-[#fde68a]/50"
                >
                  <span className="text-base flex-shrink-0">🎉</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium truncate">
                      {rec.uname || "未知用户"}
                    </div>
                    <div className="text-[10px] text-black/35 mt-0.5">UID {rec.mid}</div>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <div className="text-[10px] font-medium text-[#b45309]">
                      概率 {rec.odds} · {rec.prize.replace("一个月", "")}
                    </div>
                    <div className="text-[10px] text-black/30 mt-0.5">{new Date(rec.drawnAt).toLocaleString("zh-CN")}</div>
                  </div>
                  {/* 发放状态：中奖记录标记后不可重复发放 */}
                  {rec.rewardGranted ? (
                    <span className="flex-shrink-0 rounded-full border border-green-200 bg-green-50 px-2 py-0.5 text-[10px] font-medium text-green-600">
                      已发放
                    </span>
                  ) : (
                    <button
                      onClick={() => grantLotteryReward(rec.mid)}
                      disabled={lotteryGrantingMid === rec.mid}
                      className="flex-shrink-0 rounded-full border border-[#f59e0b]/50 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-[#b45309] hover:bg-amber-100 disabled:opacity-50"
                    >
                      {lotteryGrantingMid === rec.mid ? "标记中…" : "未发放"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 活动抽奖（主播页「其他」tab）：独立于上方「抽奖」，定期收集参与信息、线下开奖后录入结果 */}
        <div className="mt-2 rounded-xl border border-black/10 bg-white/80 p-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm font-bold">活动抽奖</h2>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  activityLottery?.winners.length
                    ? "border-amber-200 bg-amber-50 text-amber-700"
                    : activityLottery?.status === "open"
                      ? "border-green-200 bg-green-50 text-green-600"
                      : "border-black/10 bg-black/5 text-black/45"
                }`}
              >
                {activityLottery?.winners.length
                  ? "已开奖"
                  : activityLottery?.status === "open"
                    ? "进行中"
                    : activityLottery?.status === "closed"
                      ? "已截止"
                      : "未开始"}
              </span>
              {activitySaved && <span className="text-[10px] text-[#2ecc71]">已保存 ✓</span>}
            </div>
            <span className="text-[10px] text-black/40">
              参与 {activityLottery?.participants.length ?? 0} 人
            </span>
          </div>
          <p className="mb-1.5 text-[10px] text-black/40">
            显示在「主播-其他」页的「活动抽奖」卡片（位于「抽奖」下方）。点击「开始」收集参与主播 UID，「截止」停止收集；开奖在软件外进行，把中奖 UID 填入下方保存后即在主播页展示。
          </p>

          {/* 参数：标题 / 奖品 / 近30天流水门槛 */}
          <div className="space-y-1.5 rounded-lg border border-black/10 bg-black/[0.02] px-2 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="shrink-0 text-[11px] text-black/50">抽奖标题</span>
              <input
                value={activityTitleInput}
                onChange={(e) => setActivityTitleInput(e.target.value)}
                placeholder="例如：主播回馈抽奖"
                className="min-w-[140px] flex-1 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/80 outline-none focus:border-[#00a1d6]"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="shrink-0 text-[11px] text-black/50">奖品名称</span>
              <input
                value={activityPrizeInput}
                onChange={(e) => setActivityPrizeInput(e.target.value)}
                placeholder="例如：一个月舰长"
                className="w-40 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/80 outline-none focus:border-[#00a1d6]"
              />
              <span className="shrink-0 text-[11px] text-black/50">近30天流水门槛</span>
              <input
                value={activityMinRevenueInput}
                onChange={(e) => setActivityMinRevenueInput(e.target.value.replace(/[^\d]/g, ""))}
                inputMode="numeric"
                placeholder="0"
                className="w-20 rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/80 outline-none focus:border-[#00a1d6]"
              />
              <span className="text-[10px] text-black/35">电池（0=不设门槛）</span>
              <button
                onClick={saveActivityParams}
                disabled={activitySaving}
                className="ml-auto rounded bg-[#00a1d6] px-3 py-1 text-[11px] text-white hover:opacity-90 disabled:opacity-40"
              >
                {activitySaving ? "保存中…" : "保存参数"}
              </button>
            </div>
          </div>

          {/* 状态 + 开始/截止 + 复制 UID */}
          <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-black/10 px-2 py-1">
            <span className="text-[11px] text-black/50">状态</span>
            <span
              className={`text-[11px] font-medium ${
                activityLottery?.status === "open" ? "text-[#2ecc71]" : "text-black/45"
              }`}
            >
              {activityLottery?.status === "open" ? "进行中" : activityLottery?.status === "closed" ? "已截止" : "未开始"}
            </span>
            <button
              onClick={() => changeActivityStatus("start")}
              disabled={activityStatusBusy}
              className="rounded bg-[#2ecc71] px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              开始
            </button>
            <button
              onClick={() => changeActivityStatus("stop")}
              disabled={activityStatusBusy || activityLottery?.status !== "open"}
              className="rounded bg-[#e74c3c] px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40"
            >
              截止
            </button>
            <button
              onClick={copyActivityUids}
              className={`ml-auto rounded-full border px-3 py-0.5 text-[10px] font-medium transition ${
                activityCopied
                  ? "border-emerald-200 bg-emerald-50 text-emerald-600"
                  : "border-black/10 bg-white text-black/60 hover:border-black/25"
              }`}
            >
              {activityCopied ? "已复制 ✓" : "复制全部 UID"}
            </button>
          </div>

          {/* 参与用户列表 */}
          {(activityLottery?.participants.length ?? 0) === 0 ? (
            <p className="py-2 text-center text-[10px] text-black/30">暂无参与用户</p>
          ) : (
            <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto">
              {activityLottery!.participants.map((p, i) => (
                <div key={p.uid} className="flex items-center gap-2 rounded-lg border border-black/10 px-2 py-1">
                  <span className="w-5 shrink-0 text-right text-[10px] text-black/30">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{p.uname || "未知用户"}</span>
                  <span className="shrink-0 text-[10px] text-black/35">UID {p.uid}</span>
                  {p.revenue30d !== undefined && (
                    <span className="shrink-0 text-[10px] text-black/25">近30天 {p.revenue30d} 电池</span>
                  )}
                  <span className="shrink-0 text-[10px] text-black/30">
                    {p.time ? new Date(p.time).toLocaleString("zh-CN") : ""}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* 中奖用户录入 */}
          <div className="mt-1.5 rounded-lg border border-black/10 px-2 py-1.5">
            <div className="mb-1 flex items-center gap-1.5">
              <span className="text-[11px] text-black/50">中奖用户 UID</span>
              <span className="text-[10px] text-black/30">可多个，用空格 / 逗号 / 换行分隔</span>
            </div>
            <div className="flex items-start gap-2">
              <textarea
                value={activityWinnerInput}
                onChange={(e) => setActivityWinnerInput(e.target.value)}
                rows={2}
                placeholder="例如：123456, 789012"
                className="min-w-0 flex-1 resize-y rounded border border-black/10 bg-white px-1.5 py-1 text-[11px] text-black/80 outline-none focus:border-[#00a1d6]"
              />
              <button
                onClick={saveActivityWinners}
                disabled={activitySaving}
                className="shrink-0 rounded bg-[#1f1c17] px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-40"
              >
                {activitySaving ? "保存中…" : "保存中奖名单"}
              </button>
            </div>
            {activityLottery && activityLottery.winners.length > 0 && (
              <p className="mt-1 text-[10px] text-black/40">
                当前中奖：
                {activityLottery.winners
                  .map((w) => `${w.uname || "未知用户"}(UID ${w.uid})`)
                  .join("、")}
              </p>
            )}
          </div>
        </div>

        {/* 全局访问开关（kill switch）：左侧按钮一键切断/恢复
            「所有客户端对服务器 API 的访问」（放行 /api/admin/*，管理后台始终可用），
            右侧为状态与文字说明。发布后出 BUG 时的紧急止损保底措施。
            同一行右侧为网页端开关：关闭后浏览器打开网页端只显示下载客户端提示页。 */}
        <div className="mb-8 rounded-xl border border-black/10 bg-white/80 p-2">
          <div className="flex flex-wrap items-stretch gap-3">
            <div className="min-w-[220px] flex-1 flex items-stretch gap-3">
              <button
                type="button"
                onClick={() => toggleGlobalSwitch(!globalSwitchDisabled)}
                disabled={globalSwitchToggling}
                className={`flex-shrink-0 h-16 w-16 rounded-full border text-[11px] leading-tight font-medium transition active:scale-95 disabled:opacity-60 ${
                  globalSwitchDisabled
                    ? "border-[#e74c3c]/40 bg-[#e74c3c] text-white hover:brightness-105"
                    : "border-black/10 bg-white text-black/70 hover:bg-black/5"
                }`}
              >
                {globalSwitchToggling ? "处理中…" : globalSwitchDisabled ? "恢复访问" : "切断访问"}
              </button>
              <div className="min-w-0 flex-1 flex flex-col justify-center">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  全局访问开关
                  <span className={globalSwitchDisabled ? "text-[#e74c3c]" : "text-[#2ecc71]"}>
                    {globalSwitchDisabled ? "已切断" : "正常"}
                  </span>
                </div>
                <p className="text-[10px] text-black/40 mt-0.5">
                  {globalSwitchDisabled
                    ? "所有客户端对服务器 API 的访问已切断（管理后台仍可用）。点击按钮恢复。"
                    : "切断后所有客户端无法访问服务器 API（管理后台仍可用），用于出 BUG 时紧急止损。"}
                </p>
              </div>
            </div>

            <div className="hidden w-px bg-black/10 sm:block" />

            <div className="min-w-[220px] flex-1 flex items-stretch gap-3">
              <button
                type="button"
                onClick={() => toggleWebSwitch(!webSwitchDisabled)}
                disabled={webSwitchToggling}
                className={`flex-shrink-0 h-16 w-16 rounded-full border text-[14px] font-semibold transition active:scale-95 disabled:opacity-60 ${
                  webSwitchDisabled
                    ? "border-[#e74c3c]/40 bg-[#e74c3c] text-white hover:brightness-105"
                    : "border-black/10 bg-white text-black/70 hover:bg-black/5"
                }`}
              >
                {webSwitchToggling ? "处理中…" : "web"}
              </button>
              <div className="min-w-0 flex-1 flex flex-col justify-center">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  网页端
                  <span className={webSwitchDisabled ? "text-[#e74c3c]" : "text-[#2ecc71]"}>
                    {webSwitchDisabled ? "已关闭" : "开放"}
                  </span>
                </div>
                <p className="text-[10px] text-black/40 mt-0.5">
                  {webSwitchDisabled
                    ? "浏览器打开网页端只显示「请下载客户端」提示页，客户端不受影响。点击按钮恢复。"
                    : "关闭后浏览器打开网页端只显示下载客户端提示页（缓解官方限流），客户端不受影响。"}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 从服务器拉取账号数据的加载遮罩（样式与首次登录一致，因无月度数据进度故为不确定进度条） */}
      {serverLoading && (
        <div className="fixed inset-0 z-[9999] bg-white/70 backdrop-blur-sm flex items-center justify-center">
          <div className="flex flex-col items-center gap-4 w-full max-w-[300px] px-6">
            <div className="w-12 h-12 border-4 border-[#1f1c17] border-t-transparent rounded-full animate-spin"></div>
            <p className="text-base font-medium text-[#1f1c17]">加载中...</p>
            <p className="text-sm text-black/45">正在从服务器拉取该账号数据，请耐心等待</p>
            <div className="w-full">
              <div className="h-2 w-full overflow-hidden rounded-full bg-black/10">
                <div className="h-full rounded-full bg-[#1f1c17] w-1/3 progress-indeterminate"></div>
              </div>
              <p className="mt-2 text-xs text-black/55 text-center">从自建服务器获取数据，非 B站数据</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
