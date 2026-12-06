"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import type { SynthesisActivityStats, SynthesisGiftInfo } from "@/lib/gift-db";
import { showToast } from "@/lib/toast";
import { sendDanmaku } from "@/lib/barrage";
import { fetchMedicalRoomId } from "@/lib/medical-client";
import Dropdown from "@/components/Dropdown";

function fixImageUrl(url: string): string {
  if (!url) return "";
  return url.replace(/^\/\//, "https://").replace(/^http:/, "https:");
}

function formatActivityRange(start?: number, end?: number): string {
  const fmt = (ts?: number) => {
    if (!ts) return "";
    const d = new Date(ts * 1000);
    // 精简日期：仅月份.日子，如 08.26
    return `${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
  };
  const s = fmt(start);
  const e = fmt(end);
  if (s && e) return `${s} - ${e}`;
  return s || (e ? `~ ${e}` : "");
}

interface SynthesisActivityCardProps {
  activity: SynthesisActivityStats;
  index?: number;
}

/** 合成活动卡片主题：标题行与选中态使用同一浅色（与粉丝盲盒卡片一致） */
const SYNTHESIS_THEMES = [
  { header: "bg-rose-300 text-rose-950 border-rose-400", accent: "bg-rose-300 text-rose-950" },
  { header: "bg-lime-300 text-lime-950 border-lime-400", accent: "bg-lime-300 text-lime-950" },
  { header: "bg-amber-300 text-amber-950 border-amber-400", accent: "bg-amber-300 text-amber-950" },
  { header: "bg-violet-300 text-violet-950 border-violet-400", accent: "bg-violet-300 text-violet-950" },
  { header: "bg-emerald-300 text-emerald-950 border-emerald-400", accent: "bg-emerald-300 text-emerald-950" },
  { header: "bg-pink-300 text-pink-950 border-pink-400", accent: "bg-pink-300 text-pink-950" },
  { header: "bg-yellow-300 text-yellow-950 border-yellow-400", accent: "bg-yellow-300 text-yellow-950" },
  { header: "bg-green-300 text-green-950 border-green-400", accent: "bg-green-300 text-green-950" },
] as const;
/** 第一张卡片改用紫色主题，原本使用紫色的卡片改为黄色 */
const SYNTHESIS_PURPLE_THEME = SYNTHESIS_THEMES[3];
const SYNTHESIS_YELLOW_THEME = SYNTHESIS_THEMES[2];
function themeForSynthesisIndex(index: number) {
  if (index === 0) return SYNTHESIS_PURPLE_THEME;
  const theme = SYNTHESIS_THEMES[index % SYNTHESIS_THEMES.length];
  return theme === SYNTHESIS_PURPLE_THEME ? SYNTHESIS_YELLOW_THEME : theme;
}

export default function SynthesisActivityCard({ activity, index = 0 }: SynthesisActivityCardProps) {
  const [selectedAnchor, setSelectedAnchor] = useState<string>("");
  const [showDebug, setShowDebug] = useState(false);

  const filteredRecords = useMemo(() => {
    if (!selectedAnchor) return activity.profit.detailedRecords;
    return activity.profit.detailedRecords.filter(r => String(r.ruid) === selectedAnchor);
  }, [selectedAnchor, activity.profit.detailedRecords]);

  const filteredStats = useMemo(() => {
    if (!selectedAnchor) {
      return activity.profit;
    }
    const anchor = activity.profit.anchors.find(a => String(a.ruid) === selectedAnchor);
    if (!anchor) return activity.profit;
    const anchorRecords = activity.profit.detailedRecords.filter(r => String(r.ruid) === selectedAnchor);
    const giftMap = new Map<string, SynthesisGiftInfo>();
    let successCount = 0;
    for (const r of anchorRecords) {
      // 只统计产物，跳过素材记录（synthetic_result=0），与"全部主播"行为一致
      if (r.synthetic_result === 0) continue;
      // 包裹补充的批量礼物 gift_num 可能 >1，须按 gift_num 累加（与全部主播口径一致）
      const n = r.gift_num ?? 1;
      successCount += n;
      // 礼物聚合：按 gift_name 计数（只含产物）
      if (r.gift_name) {
        const key = r.gift_name;
        const existing = giftMap.get(key);
        if (existing) {
          existing.count += n;
        } else {
          giftMap.set(key, {
            gift_id: 0,
            gift_name: r.gift_name,
            gift_img: r.gift_img,
            gift_price: r.gift_price,
            count: n,
          });
        }
      }
    }
    return {
      ...activity.profit,
      totalSpent: anchor.totalSpent,
      totalEarned: anchor.totalEarned,
      profit: anchor.totalEarned - anchor.totalSpent,
      successCount,
      giftList: Array.from(giftMap.values()).sort((a, b) => a.gift_price - b.gift_price),
    };
  }, [selectedAnchor, activity.profit]);

  const totalGiftCount = filteredStats.giftList.reduce((sum, g) => sum + g.count, 0);

  // 发送合成活动盈亏弹幕到主播直播间：[吃瓜]<活动名称>活动：合成<n>个 <爆出价值>-<花费> = <盈亏>电池
  const handleSendDanmaku = async () => {
    if (!selectedAnchor) return;
    const text = `[吃瓜]${activity.name}活动：合成${totalGiftCount}个 ${filteredStats.totalEarned}-${filteredStats.totalSpent} = ${filteredStats.profit}电池`;
    const roomRes = await fetchMedicalRoomId(Number(selectedAnchor));
    if (roomRes.code !== 0 || !roomRes.data?.roomid) {
      showToast(roomRes.message || "获取直播间号失败", "error");
      return;
    }
    const res = await sendDanmaku(roomRes.data.roomid, text);
    if (res.code === 0) {
      showToast("弹幕已发送");
    } else {
      showToast(res.message || res.msg || "发送弹幕失败", "error");
    }
  };

  // 整个卡片自适应缩放
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const MIN_CARD_WIDTH = 420;
    function applyScale() {
      const containerWidth = el!.parentElement?.clientWidth ?? el!.clientWidth;
      if (containerWidth < MIN_CARD_WIDTH) {
        el!.style.zoom = String(containerWidth / MIN_CARD_WIDTH);
      } else {
        el!.style.zoom = "";
      }
    }
    applyScale();
    const ro = new ResizeObserver(applyScale);
    ro.observe(el!.parentElement || el!);
    return () => ro.disconnect();
  }, [filteredStats.giftList]);

  const theme = themeForSynthesisIndex(index);
  const activityRange = formatActivityRange(activity.start_time, activity.end_time);

  return (
    <div key={activity.id} ref={cardRef} className="w-full min-w-0 rounded-xl border border-gray-200 bg-white shadow-sm">
      {/* 标题行：使用该卡片主题色，图标/名称/时间保持单行 */}
      <div className={`flex items-center gap-2 rounded-t-xl border-b px-2 py-2 ${theme.header}`}>
        {activity.icon && <img src={fixImageUrl(activity.icon)} alt="" className="h-6 w-6 shrink-0 rounded" />}
        <div className="min-w-0 truncate text-sm font-semibold uppercase tracking-[0.15em]">
          {activity.name.slice(0, 6)}{activity.name.length > 6 ? "..." : ""}
        </div>
        {activityRange && <span className="whitespace-nowrap text-xs opacity-70">{activityRange}</span>}
        <div className="ml-auto flex items-center gap-2">
          <Dropdown
            value={selectedAnchor}
            onChange={setSelectedAnchor}
            className="rounded-full border border-gray-300 bg-gray-100 px-2.5 py-1 text-[11px] text-gray-700 outline-none flex-shrink-0"
            selectedClassName={theme.accent}
            options={[
              { value: "", label: "全部主播" },
              ...activity.profit.anchors.map((anchor) => ({
                value: String(anchor.ruid),
                label: anchor.rname || `主播${anchor.ruid}`,
              })),
            ]}
          />
        </div>
      </div>

      <div className="p-2">
        <div className="flex items-center justify-between gap-3 px-1 py-1 text-xs">
          <span className="whitespace-nowrap text-gray-500">合成 <b className="font-medium text-gray-800">{totalGiftCount}</b> 个</span>
          <span className="whitespace-nowrap text-gray-500">花费 <b className="font-medium text-gray-800">{filteredStats.totalSpent}</b></span>
          <span className="whitespace-nowrap text-gray-500">爆出 <b className="font-medium text-gray-800">{filteredStats.totalEarned}</b></span>
          <span className={`whitespace-nowrap text-sm font-bold ${filteredStats.profit >= 0 ? "text-green-600" : "text-red-500"}`}>
            {filteredStats.profit >= 0 ? "+" : ""}{filteredStats.profit}
          </span>
        </div>

        {filteredStats.giftList.length > 0 && (
          <div className="mt-2 overflow-hidden rounded-lg border border-gray-200">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="bg-gray-50 text-gray-500">
                <tr>
                  <th className="pl-3 pr-2 py-2 font-medium whitespace-nowrap">合成礼物</th>
                  <th className="px-2 py-2 font-medium text-right whitespace-nowrap w-[16%]">单价</th>
                  <th className="px-2 py-2 font-medium text-right whitespace-nowrap w-[16%]">数量</th>
                  <th className="px-2 py-2 font-medium text-right whitespace-nowrap w-[20%]">小计</th>
                </tr>
              </thead>
              <tbody>
                {filteredStats.giftList
                  .sort((a, b) => a.gift_price - b.gift_price)
                  .map((gift) => (
                    <tr
                      key={`${gift.gift_id}_${gift.gift_name}`}
                      className="border-t border-gray-100 bg-white"
                    >
                      <td className="pl-3 pr-2 py-2">
                        <div className="flex items-center gap-2">
                          {gift.gift_img && <img src={fixImageUrl(gift.gift_img)} alt="" className="w-5 h-5 rounded flex-shrink-0" />}
                          <span className="font-medium">{gift.gift_name}</span>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">{gift.gift_price}</td>
                      <td className="px-2 py-2 text-right">×{gift.count}</td>
                      <td className="px-2 py-2 text-right">{Math.floor(gift.gift_price * gift.count)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}

      {/* Debug section */}
      {showDebug && (
        <div className="mt-4 border-t border-gray-200 pt-3">
          <div className="text-xs text-black/50 mb-2">
            合成次数: {filteredRecords.filter(r => r.synthetic_result === 1).length} | 
            礼物总数: {totalGiftCount} | 
            总记录数: {filteredRecords.length} | 
            总花费: {filteredStats.totalSpent} | 
            总收益: {filteredStats.totalEarned}
          </div>
          <div className="overflow-x-auto rounded-lg border border-gray-200 max-h-[50vh] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-black/5 text-black/50 sticky top-0">
                <tr>
                  <th className="pl-2 pr-1 py-1 font-medium">#</th>
                  <th className="px-1 py-1 font-medium">礼物</th>
                  <th className="px-1 py-1 font-medium">名称</th>
                  <th className="px-1 py-1 font-medium text-right">价值</th>
                  <th className="px-1 py-1 font-medium text-right">花费</th>
                  <th className="px-1 py-1 font-medium text-right">盈亏</th>
                  <th className="px-1 py-1 font-medium">主播</th>
                  <th className="px-1 py-1 font-medium">类型</th>
                  <th className="px-1 py-1 font-medium">日期</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecords.map((r, i) => (
                  <tr key={i} className={`border-t border-black/5 ${r.synthetic_result === 1 ? "bg-green-50/50" : "bg-red-50/30"}`}>
                    <td className="pl-2 pr-1 py-1 text-black/40">{i + 1}</td>
                    <td className="px-1 py-1">
                      {r.gift_img ? <img src={fixImageUrl(r.gift_img)} alt="" className="w-5 h-5 rounded" /> : "-"}
                    </td>
                    <td className="px-1 py-1 font-medium">{r.gift_name}</td>
                    <td className="px-1 py-1 text-right">{r.gift_price}</td>
                    <td className="px-1 py-1 text-right">{r.spent}</td>
                    <td className={`px-1 py-1 text-right ${r.profit >= 0 ? "text-green-600" : "text-red-500"}`}>{r.profit}</td>
                    <td className="px-1 py-1">{r.rname || `ID:${r.ruid}`}</td>
                    <td className="px-1 py-1">{r.synthetic_result === 1 ? "合成" : "抽取/替换"}</td>
                    <td className="px-1 py-1 text-black/50">{r.date}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 盈亏弹幕：选择具体主播时显示 */}
      {selectedAnchor !== "" && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs">
          <span className="flex-1 min-w-0 text-black/80 font-medium">
            [吃瓜]{activity.name}活动：合成<b>{totalGiftCount}</b>个 <b>{filteredStats.totalEarned}</b>-<b>{filteredStats.totalSpent}</b> = <b className={filteredStats.profit >= 0 ? "text-green-600" : "text-red-500"}>{filteredStats.profit}</b>电池
          </span>
          <button
            onClick={handleSendDanmaku}
            className={`flex-shrink-0 rounded-full px-3 py-1 text-xs font-medium transition hover:opacity-90 ${theme.accent}`}
          >
            发送弹幕
          </button>
        </div>
      )}
      </div>
    </div>
  );
}

