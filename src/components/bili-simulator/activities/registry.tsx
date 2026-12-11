"use client";

/**
 * 活动配置归一化
 *
 * - 活动配置唯一数据源为服务器 /api/simulator-activities（管理员在 admin 页维护）；
 * - 所有活动都是外部模拟器网页，直接加载第三方页面，不做任何 mock 注入；
 * - 本文件把远程配置归一化为 ActivityConfig。
 */

import { useEffect, useState } from "react";
import type { ActivityConfig } from "./types";
import { serverFetch } from "@/lib/server-api";

/**
 * 把远程活动配置归一化为 ActivityConfig。
 * 远程 admin 配置格式：{ id, title, entryImage, urlTemplate, enabled }
 */
function toActivityConfig(raw: unknown): ActivityConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as {
    id?: unknown;
    title?: unknown;
    entryImage?: unknown;
    urlTemplate?: unknown;
    roomId?: unknown;
    uid?: unknown;
    enabled?: unknown;
  };
  const url = typeof a.urlTemplate === "string" ? a.urlTemplate : "";
  if (!url) return null;
  return {
    id: String(a.id || url),
    title: String(a.title || "活动"),
    entryImage: String(a.entryImage || ""),
    params: {
      roomId: Number(a.roomId) || 0,
      uid: Number(a.uid) || 0,
      url,
    },
    enabled: a.enabled !== false,
  };
}

/**
 * 从服务器拉取活动配置。
 * 软件内活动入口只展示同时满足三项的活动：已启用（最前面的复选框）、
 * admin 勾选「首页显示」、分类为「工坊」。
 */
async function fetchRemoteActivities(): Promise<ActivityConfig[]> {
  const res = await serverFetch<{ code: number; data?: { activities?: unknown[] } }>(
    "/api/simulator-activities"
  );
  const list = res?.data?.activities;
  if (!Array.isArray(list)) return [];
  return list
    .filter((raw) => {
      const a = (raw ?? {}) as { enabled?: unknown; homeVisible?: unknown; category?: unknown };
      return a.enabled !== false && a.homeVisible === true && a.category === "workshop";
    })
    .map(toActivityConfig)
    .filter((a): a is ActivityConfig => !!a && a.enabled);
}

/** 加载活动配置列表（仅返回启用的活动）：唯一数据源为服务器 admin 配置 */
export function useActivities() {
  const [activities, setActivities] = useState<ActivityConfig[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const remote = await fetchRemoteActivities();
        if (!cancelled) setActivities(remote);
      } catch {
        // 服务器不可达 / 返回异常 → 无活动入口
        if (!cancelled) setActivities([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { activities, loading };
}
