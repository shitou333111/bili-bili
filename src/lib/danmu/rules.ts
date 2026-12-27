/**
 * 弹幕共享库 · 权益规则常量（客户端与服务端共用，保证页面文案与实际判定一致）
 *
 * 权益体系（替代原积分体系）：
 * - 主播账号在服务端登录态有效（每日 05:00 校验/自动同步），且近 30 天库内弹幕达到阈值 → 有效主播；
 * - 有效主播本人 + 持有其 ≥21 级粉丝灯牌的用户享有弹幕库权益；
 * - 多个主播同时符合时：本人是有效主播优先，否则取粉丝灯牌等级最高的有效主播。
 */

export const DANMU_RULES = {
  /** 统计 / 动态评定窗口：最近 N 天滚动 */
  windowDays: 30,
  /** 粉丝灯牌等级门槛：≥ 该等级视为达标 */
  minMedalLevel: 21,
  /** 有效主播动态评定阈值：近 N 天库内弹幕条数 ≥ 该值才算有效主播 */
  anchorMinMessages30d: 1000,
  /** 每日自动校验主播登录态并增量同步的时刻（北京时间，小时 0-23） */
  dailyCheckHour: 5,
} as const;

/** 默认屏蔽词：过滤机器人的欢迎/感谢类弹幕（用户可在页面上增删） */
export const DANMU_DEFAULT_BLOCK_WORDS = ["欢迎", "感谢"] as const;

/** 本地存储键名 */
export const DANMU_BLOCK_WORDS_STORAGE_KEY = "danmu_block_words_v1";
export const DANMU_RECENT_STORAGE_KEY = "danmu_recent_v1";
