"use client";

/**
 * 模拟器活动配置类型
 *
 * 模拟器页面只展示「外部网页」入口：直接引用第三方做好的活动模拟器网页，
 * 不再维护站内 H5 + mock 算法 / API 拦截这一套实现。
 */

/** 活动必要参数：部分外部网址仍可能带 room_id / uid 占位符 */
export interface ActivityParams {
  /** 目标直播间 room_id */
  roomId: number;
  /** 目标主播 uid */
  uid: number;
  /** 外部模拟器网页地址，{room_id} / {uid} 会被替换为参数值 */
  url: string;
}

export interface ActivityConfig {
  /** 活动唯一 ID */
  id: string;
  /** 活动标题 */
  title: string;
  /** 入口卡片图片（public 下的静态资源路径，或外部 URL） */
  entryImage: string;
  /** 必要参数（room_id / uid 等） */
  params: ActivityParams;
  /** 活动是否启用（配置切换时保留停用的活动） */
  enabled: boolean;
}

/** 根据配置构建外部模拟器页面 URL */
export function buildActivityUrl(config: ActivityConfig): string {
  return config.params.url
    .replace("{room_id}", String(config.params.roomId))
    .replace("{uid}", String(config.params.uid));
}
