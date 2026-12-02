/**
 * 全局布局常量
 * 页面最大宽度由 src/lib/page-config.json 统一配置，TypeScript 和 Rust 都读它。
 */
import pageConfig from "./page-config.json";

export const PAGE_MAX_WIDTH_NUM: number = pageConfig.page_max_width;

// PC 端自定义窗口标题栏高度（Tauri 桌面 decorations:false 时由 WindowTitleBar 渲染）。
// TypeScript 与 Rust 均从 page-config.json 读取，保证子 WebView 下移量与标题栏视觉一致。
export const DESKTOP_TITLEBAR_H: number = pageConfig.desktop_titlebar_h;

// 盲盒卡片背景色板（按盲盒在列表中的展示顺序分配）
// 固定盲盒始终排在前面：心动盲盒(32251) → 下标0 暖米色，幸运盲盒(35206) → 下标1 淡蓝色
// 因此同一个盲盒在“粉丝消费”与“主播数据”中颜色一致。
export const BLIND_BOX_CARD_BG = [
  "bg-[#ffd0cc]", // 心动盲盒 - 珊瑚红
  "bg-[#c3ddff]", // 幸运盲盒 - 天蓝色
  "bg-[#ffd9a8]", // 淡橙色
  "bg-[#d9c9fb]", // 淡紫色
  "bg-[#b5e8dd]", // 淡青色
  "bg-[#ffc9e0]", // 淡粉色
  "bg-[#f7e9a0]", // 淡黄色
  "bg-[#c9e8a9]", // 淡绿色
] as const;

// 根据盲盒在列表中的展示顺序取色
export function getBlindBoxCardBg(orderIndex: number): string {
  return BLIND_BOX_CARD_BG[orderIndex % BLIND_BOX_CARD_BG.length];
}

// 历史总盈亏卡片背景色（与活动卡片色板区分，保证独一无二）
export const HISTORICAL_PNL_BG = "bg-[#f6f6f5]";