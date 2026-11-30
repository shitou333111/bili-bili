"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import GiftPanel from "./GiftPanel";
import AlphaVideoPlayer from "./AlphaVideoPlayer";
import ComboNotification from "./ComboNotification";
import type { Gift, EffectConfig, GiftEffectInfo } from "./types";
import { useActivities } from "./activities/registry";
import { openActivityNative, closeActivityNative, isTauriRuntime } from "./activities/native";
import type { ActivityConfig } from "./activities/types";
import { buildActivityUrl } from "./activities/types";
import { ensureGiftCatalogLoaded, getGiftList, getRoomGiftData } from "@/lib/gift-catalog-client";
import { getEffectsMap } from "@/lib/gift-effects-client";
import { refreshGiftData, getGiftEffectsMap, loadGiftExtraIds } from "@/lib/gift-local-store";
import { getPlatform } from "@/lib/platform";
import { serverApiUrl } from "@/lib/server-api";
import { readActivityState, writeActivityState, type BagGift } from "./activityState";
import LiveStreamBackground from "./LiveStreamBackground";
import type { StreamerInfo } from "./liveStream";

const COMBO_TIMEOUT = 5000; // 5秒连击窗口
const QUICK_GIFT_ID = 33988; // 人气票
/** 外部模拟器致谢文案（与原生层注入的 banner 文案一致） */
const EXTERNAL_ACTIVITY_NOTICE =
  "这个模拟器是直接引用的他人的👍。感谢/赞善，请根据本页面的原作者信息。如果原作者觉得不妥，可以联系我删除。";

/**
 * 模拟器静态礼物数据（同一页面会话内共享）。
 * 礼物目录 / 特效绑定 / 特效 JSON 配置在进程运行期间不变：冷启动时已由全局礼物数据仓
 * （Tauri 本地仓 / Web 服务器 12h 缓存）统一加载，进入模拟器只需解析一次，
 * 反复进出不再触发全量礼物列表与全部特效配置的拉取。
 */
type SimulatorStaticData = {
  gifts: Gift[];
  tabGifts: Record<string, Gift[] | BagGift[]>;
  effectInfoMap: Map<number, GiftEffectInfo>;
  blindboxConfig: Record<string, any>;
};
let simulatorStaticData: SimulatorStaticData | null = null;

export default function BiliSimulator({ onBack, userName, userFace, streamerInfo, muted }: { onBack: () => void; userName?: string; userFace?: string; streamerInfo?: StreamerInfo | null; muted?: boolean }) {
  const [giftPanelOpen, setGiftPanelOpen] = useState(false);
  const [currentGift, setCurrentGift] = useState<Gift | null>(null);
  const [comboGift, setComboGift] = useState<Gift | null>(null);
  const [comboHits, setComboHits] = useState(0);
  const [comboMultiplier, setComboMultiplier] = useState(1);
  const [comboProgress, setComboProgress] = useState(0);
  const [showFloatingCombo, setShowFloatingCombo] = useState(false);
  // 原生活动面板（桌面子 WebView 下方 2/3 / 移动端窗口）是否打开：仅此时显示顶部遮罩
  const [nativePanelOpen, setNativePanelOpen] = useState(false);
  // Web 端外部模拟器面板：浏览器里用页面内 iframe 承载第三方网页（原生端由子 WebView 承载）
  const [webExternalActivity, setWebExternalActivity] = useState<ActivityConfig | null>(null);
  // 活动入口卡片轮播：展开/收起 + 当前展示下标
  const [activityCarouselOpen, setActivityCarouselOpen] = useState(true);
  const [activityCarouselIndex, setActivityCarouselIndex] = useState(0);
  // Android 平台：底部栏需要额外距离，避免虚拟导航栏遮挡
  const [isAndroid, setIsAndroid] = useState(false);
  const { activities: activityConfigs } = useActivities();
  const [gifts, setGifts] = useState<Gift[]>([]);
  const [tabGifts, setTabGifts] = useState<Record<string, Gift[] | BagGift[]>>({ gift: [], fans: [], voyage: [], bag: [], all: [] });
  const [effectInfoMap, setEffectInfoMap] = useState<Map<number, GiftEffectInfo>>(new Map());
  const [loading, setLoading] = useState(true);
  const [playingEffect, setPlayingEffect] = useState<{ src: string; config: EffectConfig | null } | null>(null);
  const [blindboxConfig, setBlindboxConfig] = useState<Record<string, any>>({});
  // 多条送礼横幅队列（最多3条同时显示；新礼物到达时顶出最早的横幅）
  const [notices, setNotices] = useState<{ uid: number; gift: Gift; count: number; visible: boolean; evicting: boolean }[]>([]);
  const noticeUidRef = useRef(0);

  const comboTimerRef = useRef<number | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const comboStartTimeRef = useRef<number>(0);
  // 礼物特效播放队列：1 个正在播放 + 最多 3 个等待（共 4 个名额），队列满则丢弃不记录；
  // 同类礼物在整个播放链路（播放 + 等待）中只占一次（同时送出/爆出多个相同礼物按一次动画计算）
  const effectQueueRef = useRef<{ giftId: number; info: GiftEffectInfo }[]>([]);
  const currentEffectRef = useRef<{ giftId: number; info: GiftEffectInfo } | null>(null);
  // 特效按需回源进行中标记（防止并发触发整表重拉）
  const effectsRefreshingRef = useRef(false);
  // 活动（山海工坊）本地状态：槽位抽取状态 + 包裹合成礼物（用于持久化与还原）
  const slotStateRef = useRef<Record<string, number>>({});
  const bagGiftsRef = useRef<BagGift[]>([]);
  const giftsRef = useRef<Gift[]>([]);

  // 最终显示的连击数 = 连击次数 * 单次倍数
  const comboCount = comboHits * comboMultiplier;

  // 检测 Android 平台（底部栏需要额外高度避开虚拟导航栏）
  useEffect(() => {
    if (typeof window !== "undefined" && /Android/.test(navigator.userAgent)) {
      setIsAndroid(true);
    }
  }, []);

  // 加载礼物数据和特效配置
  useEffect(() => {
    async function loadData() {
      try {
        // 命中页面会话缓存：直接复用，不再请求全量礼物列表 / 特效配置
        if (simulatorStaticData) {
          const cached = simulatorStaticData;
          setGifts(cached.gifts);
          giftsRef.current = cached.gifts;
          setTabGifts(cached.tabGifts);
          setBlindboxConfig(cached.blindboxConfig);
          setEffectInfoMap(cached.effectInfoMap);
          setLoading(false);
          return;
        }
        // 礼物列表 + 特效绑定表：与全 APP 共用同一自动更新数据源
        // （gift-catalog / gift-effects，冷启动更新），不再读取 public/ 下手动维护的静态快照。
        let list: any[] = [];
        let effectsMap: Record<number, { web_mp4: string; web_mp4_json: string }> = {};
        let platform: Awaited<ReturnType<typeof getPlatform>> | null = null;
        if (isTauriRuntime()) {
          platform = await getPlatform();
          await ensureGiftCatalogLoaded(platform);
          const [catalogList, effectMap] = await Promise.all([
            Promise.resolve(getGiftList()),
            getEffectsMap(),
          ]);
          list = catalogList;
          effectsMap = effectMap;
        } else {
          const [giftRes, effRes] = await Promise.all([
            fetch(serverApiUrl("/api/gift-catalog")),
            fetch(serverApiUrl("/api/gift-effects?list=1")),
          ]);
          const giftData = await giftRes.json();
          const effData = await effRes.json();
          list = giftData?.data?.list || [];
          effectsMap = effData?.data?.effects || {};
        }

        // 解析礼物列表
        const parsedGifts: Gift[] = list.map((g: any) => ({
          id: g.id,
          name: g.name,
          price: (g.price ?? 0) / 100,
          img: g.img_basic || g.webp || g.gif || "",
          effect_id: g.effect_id,
          corner_mark: g.corner_mark,
          corner_background: g.corner_background,
          bag_gift: g.bag_gift,
          coin_type: g.coin_type,
        }));
        setGifts(parsedGifts);
        giftsRef.current = parsedGifts;

        // 构建礼物ID到礼物对象映射
        const giftById = new Map<number, Gift>();
        parsedGifts.forEach((g) => giftById.set(g.id, g));

        // 加载固定直播间的礼物面板数据（roomGiftList API，无需登录；所有直播间一致）
        // - Tauri：本地缓存 roomGiftList.json（与 gift-list/effects 同 TTL 12h 更新）
        // - Web：服务器代理 /api/room-gift-list（服务端 12h 缓存）
        let roomGiftData: any = null;
        if (isTauriRuntime()) {
          roomGiftData = getRoomGiftData();
        } else {
          try {
            const roomRes = await fetch(serverApiUrl("/api/room-gift-list"));
            if (roomRes.ok) {
              const roomJson = await roomRes.json();
              roomGiftData = roomJson?.data?.gift_data || null;
            }
          } catch (e) {
            console.warn("加载直播间礼物列表失败:", e);
          }
        }

        const roomList = roomGiftData?.room_gift_list;
        const goldIds: number[] = (roomList?.gold_list || []).map((g: any) => g.gift_id);
        const fansIds: number[] = [];
        const voyageIds: number[] = [];
        // tab_list 在 gift_data.tab_list（不在 room_gift_list 下）
        (roomGiftData?.tab_list || []).forEach((tab: any) => {
          const ids = (tab.list || []).map((g: any) => g.gift_id);
          if (tab.tab_id === 9) fansIds.push(...ids);
          else if (tab.tab_id === 2) voyageIds.push(...ids);
        });

        const pickByIds = (ids: number[]): Gift[] =>
          ids.map((id) => giftById.get(id)).filter((g): g is Gift => !!g);
        const allGifts = parsedGifts.filter((g) => g.bag_gift === 1 && g.coin_type === "gold");

        // "礼物"选项卡 = 直播间 roomGiftList.gold_list（原始顺序，保留既有展示顺序）+ 配置的额外礼物（去重）。
        // 礼物详情（图标/价格）从全量礼物目录（giftConfig，12h 自动更新）联表获取。
        // roomGiftList 数据（Tauri 本地缓存 / Web 服务器代理）与额外礼物配置的服务器拉取互不影响：
        // 基础礼物立即显示，额外礼物稍后异步合并进来。
        const giftTabGifts = pickByIds(goldIds);
        const giftTabIds = new Set(giftTabGifts.map((g) => g.id));
        const baseTabGifts = {
          gift: giftTabGifts,
          fans: pickByIds(fansIds).filter((g) => !giftTabIds.has(g.id)),
          voyage: pickByIds(voyageIds),
          bag: [],
          all: allGifts,
        };
        setTabGifts(baseTabGifts);
        // 本次加载结果稍后写入会话缓存（额外礼物/盲盒配置会异步补齐）
        const staticData: SimulatorStaticData = {
          gifts: parsedGifts,
          tabGifts: baseTabGifts,
          effectInfoMap: new Map(),
          blindboxConfig: {},
        };

        // 额外礼物 ID（gift-extra-ids）异步合并到"礼物"选项卡：
        // - Tauri：优先从服务器拉取并落盘缓存；服务器不可达时最多等 8s 后回退本地缓存/打包静态文件
        // - Web：直接读取打包的静态文件（本地资源，无延迟）
        const mergeExtraGiftIds = (extraGiftIds: number[]) => {
          if (!Array.isArray(extraGiftIds) || !extraGiftIds.length) return;
          setTabGifts((prev) => {
            const existingIds = new Set((prev.gift as Gift[]).map((g) => g.id));
            const extraGifts = pickByIds(extraGiftIds).filter((g) => !existingIds.has(g.id));
            if (!extraGifts.length) return prev;
            const extraIdSet = new Set(extraGifts.map((g) => g.id));
            const next = {
              ...prev,
              gift: [...(prev.gift as Gift[]), ...extraGifts],
              fans: (prev.fans as Gift[]).filter((g) => !extraIdSet.has(g.id)),
            };
            staticData.tabGifts = next;
            return next;
          });
        };
        if (isTauriRuntime() && platform) {
          loadGiftExtraIds(platform)
            .then(mergeExtraGiftIds)
            .catch((err) => console.warn("加载额外礼物配置失败:", err));
        } else {
          try {
            const extraRes = await fetch("/gift-extra-ids.json");
            if (extraRes.ok) mergeExtraGiftIds(await extraRes.json());
          } catch (e) {
            console.warn("加载额外礼物配置失败:", e);
          }
        }

        // 加载盲盒配置
        try {
          const bbRes = await fetch("/gift-blindbox.json");
          if (bbRes.ok) {
            const bbConfig = await bbRes.json();
            staticData.blindboxConfig = bbConfig;
            setBlindboxConfig(bbConfig);
          }
        } catch (e) {
          console.warn("加载盲盒配置失败:", e);
        }

        // 构建礼物ID到特效信息的映射（包含web_mp4_json）
        const eMap = new Map<number, GiftEffectInfo>();
        for (const [giftIdStr, eff] of Object.entries(effectsMap)) {
          eMap.set(Number(giftIdStr), {
            web_mp4: eff.web_mp4,
            web_mp4_json: eff.web_mp4_json,
            effect_config: null,
          });
        }

        // 批量获取特效JSON配置（按 URL 去重）
        const jsonUrls = new Set<string>();
        eMap.forEach((info) => {
          if (info.web_mp4_json) jsonUrls.add(info.web_mp4_json);
        });

        const configMap = new Map<string, EffectConfig>();
        await Promise.all(
          [...jsonUrls].map(async (url) => {
            try {
              const res = await fetch(url);
              if (res.ok) {
                const config = await res.json();
                configMap.set(url, config);
              }
            } catch (e) {
              console.warn("获取特效配置失败:", url);
            }
          })
        );

        // 将配置写入map
        eMap.forEach((info, giftId) => {
          if (info.web_mp4_json && configMap.has(info.web_mp4_json)) {
            info.effect_config = configMap.get(info.web_mp4_json) || null;
          }
        });

        staticData.effectInfoMap = eMap;
        simulatorStaticData = staticData;
        setEffectInfoMap(eMap);
      } catch (err) {
        console.error("加载礼物数据失败:", err);
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, []);

  // 合成礼物入库"包裹"选项卡（按 gift_id 去重，数量+1），并持久化到本地文件。
  // price 始终使用 B站礼物目录的电池价（目录加载时已转换为电池单位）。
  const addComposedGift = useCallback(
    (g?: { gift_id: number; gift_name?: string; gift_img?: string; gift_price?: number }) => {
      if (!g || !g.gift_id) return;
      const found = gifts.find((x) => x.id === g.gift_id);
      const base: Gift = found || {
        id: g.gift_id,
        // 目录找不到时，使用游戏配置的 gift_price（已是电池数）
        price: g.gift_price || 0,
        name: g.gift_name || "合成礼物",
        img: g.gift_img || "",
        effect_id: 0,
      };
      const existing = bagGiftsRef.current.find((b) => b.id === base.id);
      let next: BagGift[];
      if (existing) {
        next = bagGiftsRef.current.map((b) =>
          b.id === base.id ? { ...b, count: b.count + 1 } : b
        );
      } else {
        next = [...bagGiftsRef.current, { ...base, count: 1 }];
      }
      bagGiftsRef.current = next;
      setTabGifts((prev) => ({ ...prev, bag: next }));
      writeActivityState({ slot_state: slotStateRef.current, bag_gifts: next });
    },
    [gifts]
  );

  // 恢复活动本地状态（槽位抽取状态 + 包裹礼物），下次打开可还原
  useEffect(() => {
    if (loading || !isTauriRuntime()) return;
    (async () => {
      const st = await readActivityState();
      slotStateRef.current = st.slot_state;
      if (st.bag_gifts.length) {
        // 用 B站礼物目录修正持久化数据中的价格/名称/图标/特效
        const catalog = giftsRef.current;
        const migrated = st.bag_gifts.map((bg) => {
          const found = catalog.find((g) => g.id === bg.id);
          return found ? { ...bg, ...found } : bg;
        });
        bagGiftsRef.current = migrated;
        setTabGifts((prev) => ({ ...prev, bag: migrated }));
        writeActivityState({ slot_state: slotStateRef.current, bag_gifts: migrated });
      }
    })();
  }, [loading]);

  // 便捷礼物（人气票）
  const quickGift = useMemo(() => {
    return gifts.find(g => g.id === QUICK_GIFT_ID) || gifts[0];
  }, [gifts]);

  // 是否周五（本地时间）
  const isFriday = useMemo(() => {
    const d = new Date();
    return d.getDay() === 5;
  }, []);

  // 盲盒礼物卡片的 corner_mark 覆盖（非周五 mark / 周五 fridayMark）
  const cornerMarkOverride = useMemo(() => {
    const map: Record<number, string> = {};
    Object.entries(blindboxConfig).forEach(([id, cfg]) => {
      map[Number(id)] = isFriday ? cfg.fridayMark : cfg.mark;
    });
    return map;
  }, [blindboxConfig, isFriday]);

  // 根据盲盒概率抽取具体礼物
  const rollBlindbox = useCallback(
    (giftId: number): Gift | null => {
      const cfg = blindboxConfig[giftId];
      if (!cfg) return null;
      const rewards = isFriday ? cfg.fridayRewards : cfg.rewards;
      if (!rewards || rewards.length === 0) return null;
      const total = rewards.reduce((s: number, r: any) => s + r.prob, 0);
      let rand = Math.random() * total;
      let picked: any = rewards[rewards.length - 1];
      for (const r of rewards) {
        rand -= r.prob;
        if (rand <= 0) {
          picked = r;
          break;
        }
      }
      // 从目录中查找完整礼物信息（含图标），找不到则回退为仅 id/name
      const found = gifts.find((g) => g.id === picked.id);
      return (
        found || {
          id: picked.id,
          name: picked.name,
          price: 0,
          img: "",
          effect_id: 0,
        }
      );
    },
    [blindboxConfig, isFriday, gifts]
  );

  // 横幅队列：让未显示的横幅按顺序提升为可见，最多3条同时可见
  const promoteNotices = useCallback(
    (list: { uid: number; gift: Gift; count: number; visible: boolean; evicting: boolean }[]) => {
      let visible = list.filter((n) => n.visible && !n.evicting).length;
      if (visible >= 3) return list;
      return list.map((n) => {
        if (visible >= 3) return n;
        if (n.visible) return n;
        visible += 1;
        return { ...n, visible: true, evicting: false };
      });
    },
    []
  );

  // 新增或更新一条横幅（同礼物连击累加；新礼物在满3条时顶出最早的横幅）
  const addNotice = useCallback(
    (gift: Gift, count: number) => {
      setNotices((prev) => {
        const existing = prev.find((n) => n.gift.id === gift.id);
        if (existing) {
          return promoteNotices(
            prev.map((n) => (n.gift.id === gift.id ? { ...n, count: n.count + count } : n))
          );
        }
        let next = [
          ...prev,
          { uid: noticeUidRef.current++, gift, count, visible: false, evicting: false },
        ];
        // 已满3条：把最早的可见横幅置为顶出状态（滑出后移除）
        const visibleCount = next.filter((n) => n.visible && !n.evicting).length;
        if (visibleCount >= 3) {
          const oldestIdx = next.findIndex((n) => n.visible && !n.evicting);
          if (oldestIdx >= 0) {
            next[oldestIdx] = { ...next[oldestIdx], evicting: true };
          }
        }
        return promoteNotices(next);
      });
    },
    [promoteNotices]
  );

  // 移除一条横幅（自动腾出位置给排队中的下一条）
  const dismissNotice = useCallback(
    (uid: number) => {
      setNotices((prev) => promoteNotices(prev.filter((n) => n.uid !== uid)));
    },
    [promoteNotices]
  );

  // 清理连击计时器
  const clearComboTimers = useCallback(() => {
    if (comboTimerRef.current) {
      clearTimeout(comboTimerRef.current);
      comboTimerRef.current = null;
    }
    if (progressTimerRef.current) {
      cancelAnimationFrame(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  }, []);

  // 重置连击状态
  const resetCombo = useCallback(() => {
    clearComboTimers();
    setComboHits(0);
    setComboProgress(0);
    setComboMultiplier(1);
    setShowFloatingCombo(false);
    setComboGift(null);
    setNotices([]);
  }, [clearComboTimers]);

  // 开始/更新连击（内部方法）
  const startComboProgress = useCallback((gift: Gift, multiplier: number, isNew: boolean) => {
    if (isNew) {
      setComboGift(gift);
      setComboHits(1);
      setComboMultiplier(multiplier);
    } else {
      setComboHits(h => h + 1);
    }

    comboStartTimeRef.current = Date.now();
    setComboProgress(1);

    const updateProgress = () => {
      const elapsed = Date.now() - comboStartTimeRef.current;
      const remaining = Math.max(0, 1 - elapsed / COMBO_TIMEOUT);
      setComboProgress(remaining);
      if (remaining > 0) {
        progressTimerRef.current = requestAnimationFrame(updateProgress);
      } else {
        // 倒计时结束，重置连击
        resetCombo();
      }
    };
    if (progressTimerRef.current) cancelAnimationFrame(progressTimerRef.current);
    progressTimerRef.current = requestAnimationFrame(updateProgress);

    if (comboTimerRef.current) clearTimeout(comboTimerRef.current);
    comboTimerRef.current = window.setTimeout(() => {
      resetCombo();
    }, COMBO_TIMEOUT);
  }, [resetCombo]);

  // 立即开始播放一个特效
  const playNow = useCallback((item: { giftId: number; info: GiftEffectInfo }) => {
    currentEffectRef.current = item;
    setPlayingEffect({
      src: item.info.web_mp4,
      config: item.info.effect_config || null,
    });
    // 大礼物自动关闭礼物面板，显示悬浮连击按钮
    setGiftPanelOpen(false);
    setShowFloatingCombo(true);
  }, []);

  // 特效入队：当前无播放则立即播放；有播放则排队（最多 3 个等待名额，含当前播放共 4 个）。
  // 同类礼物在播放+等待中已存在时不重复入队；队列已满则丢弃不记录不排队。
  const enqueueEffect = useCallback(
    (giftId: number, info: GiftEffectInfo) => {
      if (currentEffectRef.current?.giftId === giftId) return;
      if (effectQueueRef.current.some((q) => q.giftId === giftId)) return;
      if (!currentEffectRef.current) {
        playNow({ giftId, info });
        return;
      }
      if (effectQueueRef.current.length >= 3) return;
      effectQueueRef.current.push({ giftId, info });
    },
    [playNow],
  );

  // 触发送礼（count: 单次数量）
  const triggerGift = useCallback((gift: Gift, count: number = 1) => {
    // 包裹礼物：送出后扣减库存，库存归零则从包裹移除
    const bagGift = bagGiftsRef.current.find((b) => b.id === gift.id);
    if (bagGift) {
      const newCount = Math.max(0, bagGift.count - count);
      const next = newCount > 0
        ? bagGiftsRef.current.map((b) => (b.id === gift.id ? { ...b, count: newCount } : b))
        : bagGiftsRef.current.filter((b) => b.id !== gift.id);
      bagGiftsRef.current = next;
      setTabGifts((prev) => ({ ...prev, bag: next }));
      writeActivityState({ slot_state: slotStateRef.current, bag_gifts: next });
    }
    // 连击身份始终是被点击的礼物（盲盒保持"盲盒连击"状态）
    const comboIdentity = gift;
    const isBlindbox = !!blindboxConfig[gift.id];

    // 本次送礼可能触发特效的礼物集合：非盲盒为礼物本身；盲盒为爆出的各礼物类型（每类只记一次）
    const pendingEffectGifts: Gift[] = [];

    if (isBlindbox && count > 1) {
      // 批量盲盒：送出的每一个礼物都独立按概率抽取，按爆出结果聚合，逐类生成横幅
      const popCounts = new Map<number, number>();
      for (let i = 0; i < count; i++) {
        const popped = rollBlindbox(gift.id);
        if (popped) {
          popCounts.set(popped.id, (popCounts.get(popped.id) || 0) + 1);
          // 盲盒按爆出的礼物排队：每种爆出礼物只记录一次
          if (!pendingEffectGifts.some((g) => g.id === popped.id)) pendingEffectGifts.push(popped);
        }
      }
      popCounts.forEach((n, pid) => {
        const pg = gifts.find((g) => g.id === pid);
        if (pg) addNotice(pg, n);
      });
    } else {
      // 单个盲盒：抽取一次；非盲盒：直接用原礼物
      let noticeGift = gift;
      if (isBlindbox) {
        const popped = rollBlindbox(gift.id);
        if (popped) noticeGift = popped;
      }
      pendingEffectGifts.push(noticeGift);
      addNotice(noticeGift, count);
    }

    const isNewCombo = !comboGift || comboGift.id !== comboIdentity.id;

    startComboProgress(comboIdentity, count, isNewCombo);

    // 清除选中状态
    setCurrentGift(null);

    // 已在特效表内的礼物 → 入队播放（当前无播放则立即播，有则排队，最多 1 播放 + 3 等待）
    const readyEffects = pendingEffectGifts.filter((g) => effectInfoMap.has(g.id));
    readyEffects.forEach((g) => {
      enqueueEffect(g.id, effectInfoMap.get(g.id)!);
    });

    // 特效按需回源（③）：有 effect_id 但本地特效表缺失（如 B站 新礼物尚未同步）的礼物，
    // 强制整表重拉并回填，随后入队重试播放（仅 Tauri 本地化数据仓场景）。
    const missingEffects = pendingEffectGifts.filter((g) => (g.effect_id ?? 0) > 0 && !effectInfoMap.has(g.id));
    if (missingEffects.length > 0 && isTauriRuntime() && !effectsRefreshingRef.current) {
      effectsRefreshingRef.current = true;
      (async () => {
        try {
          const platform = await getPlatform();
          await refreshGiftData(platform); // 整表重拉（跳过 TTL），覆盖本地文件
          for (const g of missingEffects) {
            const bind = getGiftEffectsMap()[g.id];
            if (!bind) continue;
            let config: EffectConfig | null = null;
            try {
              const res = await fetch(bind.web_mp4_json);
              if (res.ok) config = await res.json();
            } catch {
              config = null;
            }
            const info: GiftEffectInfo = {
              web_mp4: bind.web_mp4,
              web_mp4_json: bind.web_mp4_json,
              effect_config: config,
            };
            setEffectInfoMap((prev) => {
              const next = new Map(prev);
              next.set(g.id, info);
              return next;
            });
            enqueueEffect(g.id, info);
          }
        } catch (err) {
          console.error("[BiliSimulator] 特效按需回源失败:", err);
        } finally {
          effectsRefreshingRef.current = false;
        }
      })();
    }
  }, [comboGift, effectInfoMap, startComboProgress, blindboxConfig, rollBlindbox, addNotice, gifts, enqueueEffect]);

  const handleEffectEnded = useCallback(() => {
    const next = effectQueueRef.current.shift();
    if (next) {
      playNow(next);
    } else {
      currentEffectRef.current = null;
      setPlayingEffect(null);
    }
  }, [playNow]);

  const selectGift = useCallback((gift: Gift) => {
    setCurrentGift(gift);
  }, []);

  // 发送指定礼物（长按数量/点击选中卡片投喂）
  const sendGiftFor = useCallback((gift: Gift, count: number) => {
    triggerGift(gift, count);
  }, [triggerGift]);

  // 连击状态下点击（继续连击）
  const handleComboClick = useCallback(() => {
    if (comboGift) {
      triggerGift(comboGift, comboMultiplier);
    }
  }, [comboGift, comboMultiplier, triggerGift]);

  const toggleGiftPanel = useCallback(() => {
    setGiftPanelOpen(o => !o);
  }, []);

  const handleQuickGiftClick = useCallback(() => {
    if (quickGift) {
      triggerGift(quickGift, 1);
    }
  }, [quickGift, triggerGift]);

  useEffect(() => {
    return () => clearComboTimers();
  }, [clearComboTimers]);

  // 当前启用的活动列表（不设上限，多活动并列展示，各自可点）。单活动不滑动。
  // 如果有主播信息，覆盖 room_id 和 uid 为当前主播的
  const activitiesWithStreamer = useMemo(
    () =>
      (activityConfigs || []).map((base) => {
        if (!streamerInfo) return base;
        return {
          ...base,
          params: {
            ...base.params,
            roomId: streamerInfo.roomId,
            uid: streamerInfo.uid,
            anchorName: streamerInfo.uname,
          },
        };
      }),
    [activityConfigs, streamerInfo]
  );

  // 活动入口卡片轮播：展开且多活动时，每 4s 自动切换到下一张（左右轮播）
  useEffect(() => {
    if (!activityCarouselOpen || activitiesWithStreamer.length <= 1) return;
    const t = setInterval(() => {
      setActivityCarouselIndex((i) => (i + 1) % activitiesWithStreamer.length);
    }, 4000);
    return () => clearInterval(t);
  }, [activityCarouselOpen, activitiesWithStreamer.length]);
  // 活动数量变化时重置到第一张
  useEffect(() => {
    setActivityCarouselIndex(0);
  }, [activitiesWithStreamer.length]);

  // 点击活动入口：
  //  - 原生客户端：用原生 WebView 面板打开真实 H5（内置活动注入 mock）；
  //  - 浏览器/Web：内置 B站活动无法 mock（不再维护本地复刻页），但外部模拟器是直接引用
  //    第三方网页，Web 端用页面内 iframe 面板即可完整游玩，并在面板底部展示致谢 banner。
  const handleActivityCardClick = useCallback(async (activity: ActivityConfig) => {
    if (!activity) return;
    if (!isTauriRuntime()) {
      if (activity.kind === "external") setWebExternalActivity(activity);
      return;
    }
    // 把上次保存的槽位抽取状态传给原生层，活动页打开即可还原
    const opened = await openActivityNative(activity, slotStateRef.current);
    if (opened) {
      // 原生面板打开后，前端只需显示顶部遮罩（点击关闭），底部面板由原生子 WebView 承载
      setNativePanelOpen(true);
    }
  }, []);

  // 关闭原生活动面板（顶部遮罩点击时调用）
  const handleCloseActivity = useCallback(async () => {
    setNativePanelOpen(false);
    setWebExternalActivity(null);
    await closeActivityNative();
  }, []);

  // 监听原生面板关闭事件（返回按钮 / 原生层主动关闭）同步前端状态
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      if (!isTauriRuntime()) return;
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen("activity-panel-closed", () => {
        setNativePanelOpen(false);
      });
    })();
    return () => {
      unlisten?.();
    };
  }, []);

  // 监听活动面板状态事件：
  //  - activity-slot-sync：槽位抽取/替换后同步状态，前端持久化到本地文件
  //  - activity-compose：合成成功后把礼物放入"包裹"选项卡并持久化
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisteners: Array<() => void> = [];
    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const un1 = await listen<{ slots: Record<string, number> }>("activity-slot-sync", (e) => {
        slotStateRef.current = e.payload?.slots || {};
        writeActivityState({
          slot_state: slotStateRef.current,
          bag_gifts: bagGiftsRef.current,
        });
      });
      const un2 = await listen<{
        gift: { gift_id: number; gift_name?: string; gift_img?: string; gift_price?: number };
      }>("activity-compose", (e) => {
        addComposedGift(e.payload?.gift);
      });
      unlisteners = [un1, un2];
    })();
    return () => {
      unlisteners.forEach((u) => u());
    };
  }, [addComposedGift]);

  // 悬浮连击按钮环形进度
  const floatRingR = 25;
  const floatRingC = 2 * Math.PI * floatRingR;

  if (loading) {
    return (
      <div className="fixed inset-0 z-[9999] bg-[#2B1F2B] flex items-center justify-center" style={{ maxWidth: "var(--page-max-width)", margin: "0 auto" }}>
        <div className="text-white/60">加载中...</div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[9999] bg-[#2B1F2B] flex flex-col overflow-hidden" style={{ maxWidth: "var(--page-max-width)", margin: "0 auto" }}>
      {/* 直播流背景（最底层） */}
      {streamerInfo && <LiveStreamBackground roomId={streamerInfo.roomId} panelOpen={nativePanelOpen} muted={muted} />}
      {!streamerInfo && <div className="absolute inset-0 bg-[#2B1F2B]" />}

      {/* 顶部栏（安全区 padding-top 移到此处，让视频可铺满全屏） */}
      <div className="relative z-30 flex items-center px-3 pb-2" style={{ paddingTop: "calc(var(--safe-top, 0px) + 12px)" }}>
        <button
          onClick={onBack}
          className="w-8 h-8 flex items-center justify-center rounded-full bg-black/20 backdrop-blur-sm z-10"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" opacity="0.95">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>

        {/* 主播胶囊badge - 使用当前主播头像和昵称 */}
        <div
          className="flex items-center rounded-full pl-0.5 pr-3 ml-2"
          style={{ backgroundColor: "rgba(119, 108, 112, 0.5)", height: "26px" }}
        >
          <div className="w-[22px] h-[22px] rounded-full overflow-hidden flex items-center justify-center bg-gradient-to-br from-pink-400 to-purple-500">
            {streamerInfo?.face ? (
              <img src={streamerInfo.face} alt="" className="w-full h-full object-cover" />
            ) : (
              <span className="text-white text-xs">📺</span>
            )}
          </div>
          <div className="ml-1.5">
            <div className="text-white text-[11px] font-medium leading-none">
              {streamerInfo?.uname || "主播昵称"}
            </div>
          </div>
        </div>
      </div>

      {/* 大礼物特效 - 在活动卡片/横幅之上，礼物面板之下，可遮住横幅 */}
      {playingEffect && (
        <div className="absolute inset-0 z-[25] pointer-events-none">
          <AlphaVideoPlayer
            src={playingEffect.src}
            config={playingEffect.config}
            onEnded={handleEffectEnded}
          />
        </div>
      )}

      {/* 连击长条通知队列 - 最多3条同时显示；新的从底部出现，旧的往上移，最老的从顶部隐去 */}
      {notices.filter((n) => n.visible).map((n, idx, arr) => (
        <ComboNotification
          key={n.uid}
          gift={n.gift}
          count={n.count}
          stackIndex={arr.length - 1 - idx}
          evicting={n.evicting}
          userName={userName}
          userFace={userFace}
          isPanelOpen={giftPanelOpen}
          isAnimating={!!playingEffect}
          onDismiss={() => dismissNotice(n.uid)}
        />
      ))}

      {/* 右下角悬浮连击按钮 - 在特效上方，可点击 */}
      {showFloatingCombo && comboGift && comboProgress > 0 && (
        <button
          onClick={handleComboClick}
          className="absolute right-4 bottom-24 z-50 w-[64px] h-[64px] flex items-center justify-center"
        >
          {/* 粉色填充圆 - 一体 */}
          <div
            className="absolute inset-0 rounded-full"
            style={{
              background: "linear-gradient(180deg, #FF7B9F 0%, #F04A7D 100%)",
            }}
          />
          {/* 单个白色倒计时光环 - 不贴边露出粉色边缘 */}
          <svg className="absolute inset-0 -rotate-90" width="64" height="64">
            <circle
              cx="32"
              cy="32"
              r={floatRingR}
              fill="none"
              stroke="white"
              strokeWidth="3.5"
              strokeLinecap="butt"
              strokeDasharray={floatRingC}
              strokeDashoffset={floatRingC * (1 - comboProgress)}
            />
          </svg>
          <img
            src={comboGift.img}
            alt={comboGift.name}
            className="relative z-10 w-8 h-8 object-contain"
          />
          <span className="absolute bottom-1.5 z-10 text-white text-[11px] font-bold drop-shadow-md">
            x{comboCount}
          </span>
        </button>
      )}

      {/* 活动入口卡片 - 占一个位置，多活动左右轮播；下方按钮居中收起/展开（向上弹出动画）。全部未勾选则不显示 */}
      <div className="absolute right-3 bottom-24 z-20 flex flex-col items-center gap-1.5" style={{ display: showFloatingCombo && comboGift ? "none" : "flex" }}>
        {activitiesWithStreamer.length > 0 && (
          <>
            {/* 轮播槽（收起时向上收起隐藏，带过渡动画） */}
            <div
              className="overflow-hidden transition-all duration-300 ease-out"
              style={{
                maxHeight: activityCarouselOpen ? 112 : 0,
                opacity: activityCarouselOpen ? 1 : 0,
                transform: activityCarouselOpen ? "translateY(0)" : "translateY(8px)",
              }}
            >
              <div className="relative w-20 h-24">
                {activitiesWithStreamer.map((activity, i) => (
                  <button
                    key={activity.id}
                    className="absolute top-0 left-0 w-20 h-24 rounded-lg overflow-hidden shadow-lg bg-black/40 transition-transform duration-500 ease-in-out"
                    style={{ transform: `translateX(${(i - activityCarouselIndex) * 88}px)` }}
                    onClick={() => handleActivityCardClick(activity)}
                  >
                    <img
                      src={activity.entryImage}
                      alt={activity.title || ""}
                      className="block w-full h-full object-contain"
                    />
                  </button>
                ))}
              </div>
            </div>
            {/* 收起/展开按钮：隐藏时上三角（点击展开），显示时下三角（点击收起）；扁平 chevron 图标 */}
            <button
              type="button"
              onClick={() => setActivityCarouselOpen((v) => !v)}
              className="flex h-5 w-9 items-center justify-center rounded-full bg-[#6b6b6b]/70 text-white/90 transition-colors hover:bg-[#7a7a7a]/80"
              aria-label={activityCarouselOpen ? "收起活动入口" : "展开活动入口"}
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="10"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  transform: activityCarouselOpen ? "none" : "rotate(180deg)",
                  transition: "transform 0.25s ease",
                }}
                aria-hidden="true"
              >
                <path d="M4 7l8 8 8-8" />
              </svg>
            </button>
          </>
        )}
      </div>

      {/* 底部栏 - 绝对定位，Android 平台额外上移避开虚拟导航栏 */}
      <div className="absolute bottom-0 inset-x-0 z-30 px-3 pb-1.5 pt-1.5" style={{ paddingBottom: isAndroid ? "24px" : "var(--safe-bottom, 0px)" }}>
        <div className="flex items-center gap-2">
          {/* 聊天输入框（底色与主播badge一致） */}
          <div className="flex-1 h-10 backdrop-blur-sm rounded-full flex items-center px-3.5" style={{ backgroundColor: "rgba(119, 108, 112, 0.5)" }}>
            <span className="text-white/50 text-xs">弹幕支持下～</span>
            <button className="ml-auto">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="#FFD700">
                <circle cx="12" cy="12" r="10" />
                <path d="M8 14s1.5 2 4 2 4-2 4-2" stroke="black" strokeWidth="1.5" fill="none" strokeLinecap="round" />
                <circle cx="9" cy="10" r="1" fill="black" />
                <circle cx="15" cy="10" r="1" fill="black" />
              </svg>
            </button>
          </div>

          {/* 便捷礼物按钮（人气票）- 连击状态下隐藏 */}
          {quickGift && !(showFloatingCombo && comboGift?.id === quickGift.id) && (
            <button
              onClick={handleQuickGiftClick}
              className="w-10 h-10 shrink-0 relative flex items-center justify-center"
            >
              <div className="absolute inset-0 rounded-full" style={{ backgroundColor: "rgba(119, 108, 112, 0.5)" }} />
              <img
                src={quickGift.img}
                alt={quickGift.name}
                className="w-7 h-7 object-contain relative z-10"
                style={{ filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.3))" }}
              />
            </button>
          )}

          {/* 礼物按钮 */}
          <button
            onClick={toggleGiftPanel}
            className="w-10 h-10 shrink-0 flex items-center justify-center relative"
          >
            <div className="absolute inset-0 rounded-full" style={{ backgroundColor: "rgba(119, 108, 112, 0.5)" }} />
            <img
              src="/gift-icon.webp"
              alt="礼物"
              className="w-full h-full object-contain relative z-10"
            />
          </button>
        </div>
      </div>

      <GiftPanel
        isOpen={giftPanelOpen}
        onClose={() => setGiftPanelOpen(false)}
        tabGifts={tabGifts}
        selectedGift={currentGift}
        comboGift={!showFloatingCombo ? comboGift : null}
        comboProgress={comboProgress}
        comboCount={comboCount}
        onSelectGift={selectGift}
        onSendGiftFor={sendGiftFor}
        onComboClick={handleComboClick}
        balance={10000}
        cornerMarkOverride={cornerMarkOverride}
      />

      {/* 活动原生面板顶部遮罩 - 原生面板占据下方 2/3，遮罩覆盖上方 1/3，点击关闭（同礼物面板交互）。
          透明背景：让上方的直播流背景透出（用户要求看到直播流，而非黑色遮罩） */}
      {nativePanelOpen && (
        <div
          className="absolute inset-x-0 top-0 z-[40] transition-opacity duration-300"
          style={{ height: "33.333%", backgroundColor: "transparent" }}
          onClick={handleCloseActivity}
        />
      )}

      {/* Web 端外部模拟器面板：手机窄屏下整屏承载（与客户端拉起全屏子 WebView 一致），
          宽屏保持下方 2/3 面板 + 上方 1/3 透明遮罩可点击关闭。
          第三方网页放进 iframe 直接游玩。致谢 banner 与客户端形式一致：拼接在内容流最下方，
          只有滚动到底部才可见（跨域 iframe 无法注入 DOM，只能放在面板滚动容器内、iframe 之后）。
          标题栏用 sticky 固定在面板顶部，滚动时保持可见（对齐客户端的固定标题栏）。 */}
      {webExternalActivity && (
        <>
          <div
            className="absolute inset-x-0 top-0 z-[60] hidden sm:block"
            style={{ height: "33.333%", backgroundColor: "transparent" }}
            onClick={handleCloseActivity}
          />
          <div className="absolute inset-x-0 bottom-0 z-[61] h-full overflow-y-auto overscroll-contain border-t border-white/10 bg-black sm:h-[66.667%] sm:rounded-t-xl">
            <div className="sticky top-0 z-10 flex h-11 items-center justify-center bg-black">
              <span className="max-w-[70%] truncate text-[15px] text-white/90">{webExternalActivity.title || "活动"}</span>
              <button
                type="button"
                className="absolute right-2 flex h-8 w-8 items-center justify-center rounded-full text-white/70 hover:bg-white/10"
                aria-label="关闭活动"
                onClick={handleCloseActivity}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            {/* iframe 高度 = 面板可视高度 - 标题栏：首屏刚好铺满面板，banner 位于其下方 */}
            <div style={{ height: "calc(100% - 44px)" }}>
              <iframe
                src={buildActivityUrl(webExternalActivity)}
                title={webExternalActivity.title || "外部模拟器"}
                className="h-full w-full border-0 bg-black"
                allow="autoplay; fullscreen; gamepad; clipboard-write"
              />
            </div>
            <div className="border-t border-white/10 bg-black/80 px-3 py-2 text-center text-[12px] leading-relaxed text-white">
              <div>{EXTERNAL_ACTIVITY_NOTICE}</div>
              <div className="mt-0.5">
                原网址{" "}
                <a
                  href={buildActivityUrl(webExternalActivity)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all text-[#7cc4ff] underline"
                >
                  {buildActivityUrl(webExternalActivity)}
                </a>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
