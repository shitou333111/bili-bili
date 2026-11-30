"use client";

/**
 * 活动配置系统类型定义
 *
 * 设计目标：B站活动经常更换，活动配置以服务器 admin 配置（.data/admin-config.json）为唯一数据源，
 * 每套活动可自定义：标题、入口图片、URL 模板、必要参数(room_id/uid)、背后玩法算法类型。
 *
 * - algorithmType 决定用哪套 mock 算法（algorithms.ts 注册表 → mock-shim.js 分派）
 * - 所有活动统一以 iframe 模式打开真实 H5（原生客户端注入 mock-shim 本地返回模拟数据），
 *   不再维护浏览器本地复刻页。
 */

export type ActivityPageType = "iframe";

export type ActivityRenderMode = "iframe";

/** 活动必要参数：真实 H5 页面需要的目标直播间 room_id 与主播 uid */
export interface ActivityParams {
  /** 目标直播间 room_id（活动页必要参数） */
  roomId: number;
  /** 目标主播 uid（活动页必要参数） */
  uid: number;
  /** 主播昵称（可选，展示用） */
  anchorName?: string;
  /** 真实 H5 页面地址模板，{room_id} / {uid} 会被替换为参数值 */
  url: string;
}

export interface ActivityConfig {
  /** 活动唯一 ID（对应注册表中的 pageType 组件） */
  id: string;
  /** 活动标题 */
  title: string;
  /** 入口卡片图片（public 下的静态资源路径，或外部 URL） */
  entryImage: string;
  /** 页面类型：统一为 iframe（打开真实 H5 + 注入 mock） */
  pageType: ActivityPageType;
  /** 渲染模式：统一为 iframe */
  mode: ActivityRenderMode;
  /** 必要参数（room_id / uid 等） */
  params: ActivityParams;
  /** 活动是否启用（配置切换时保留停用的活动） */
  enabled: boolean;
  /**
   * 活动类型：
   * - builtin（默认）：B站活动页 + 拦截 API 的 mock 算法；
   * - external：直接引用第三方模拟器网页（不注入 mock，仅在页面底部加致谢 banner）。
   */
  kind?: "builtin" | "external";
  /**
   * 算法类型：对应 algorithms.ts 注册表中的一个键，决定 mock-shim 使用哪套 mock 算法
   * 返回当前活动页面的模拟数据。缺省按 "stone-gongfang"（晶石工坊）处理。
   */
  algorithmType?: string;
  /** 算法类型专属参数（透传给 mock-shim 的 CONFIG，可覆盖算法默认值） */
  algorithmParams?: Record<string, unknown>;
}

/** 活动页面组件通用 Props */
export interface ActivityPageProps {
  /** 当前活动配置 */
  config: ActivityConfig;
  /** 返回上一页 */
  onBack: () => void;
  /** 当前登录用户昵称（模拟） */
  userName?: string;
}

/** 根据配置构建真实 H5 页面 URL */
export function buildActivityUrl(config: ActivityConfig): string {
  return config.params.url
    .replace("{room_id}", String(config.params.roomId))
    .replace("{uid}", String(config.params.uid));
}

/**
 * 从 URL 模板中提取字面的 room_id / uid 数值（仅匹配数字，占位符如 {room_id} 不命中）。
 * 用于 roomId / uid 配置为 0 时的兜底默认值：优先取 URL 模板中自带的真实参数。
 */
export function extractRoomUidFromUrl(url: string): { roomId?: number; uid?: number } {
  const out: { roomId?: number; uid?: number } = {};
  const query = (url.split("?")[1] ?? "") + "&" + (url.split("#")[1] ?? "");
  const mRoom = query.match(/[?&]room_id=(\d+)/);
  const mUid = query.match(/[?&]uid=(\d+)/);
  if (mRoom) out.roomId = Number(mRoom[1]);
  if (mUid) out.uid = Number(mUid[1]);
  return out;
}
