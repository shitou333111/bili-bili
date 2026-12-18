/**
 * 糖果奇灯（S4 lantern）本地模拟器配置
 *
 * 数据来源：官方 LanternGameInfo 真实响应（act_id=111204）
 *   价格 / 奖励名称 / 礼物图 / 价值由 scripts/moni/update.mjs 自动同步到 levels.json，
 *   运行时以 levels.json 为准；下方 BASE_LEVELS 仅作接口不可用时的兜底默认值。
 * 规则：选中必亮；周围 8 盏各 32% 概率引燃；被引燃的继续链式；点亮全盘过关；
 *       至少通过第 1 关可主动退出结算；通过第 5 关自动结算。
 */

import generated from "./levels.json";

export type MoniReward = {
  name: string;
  image: string;
  /** 礼物价值（电池） */
  value: number;
};

export type MoniLevel = {
  level: number;
  name: string;
  /** 列数 */
  cols: number;
  /** 行数 */
  rows: number;
  /** 单次点灯价格（电池） */
  price: number;
  reward: MoniReward;
};

/** 兜底占位图：仅当 levels.json 缺少对应关卡时使用；同步后的真实礼物图在 levels.json 中 */
export const PLACEHOLDER_IMG =
  "https://i0.hdslb.com/bfs/live/761a2882e8ddf0aba31773407ee437c20cfa4aa2.png";

export const IGNITE_RATE = 0.32;
export const DEFAULT_GOLD = 100000;
export const MAX_LEVEL = 5;

const BASE_LEVELS: MoniLevel[] = [
  {
    level: 1,
    name: "糖果林地",
    cols: 3,
    rows: 3,
    price: 106,
    reward: { name: "糖霜铃铛", image: PLACEHOLDER_IMG, value: 350 },
  },
  {
    level: 2,
    name: "礼盒集市",
    cols: 4,
    rows: 3,
    price: 167,
    reward: { name: "姜饼小人", image: PLACEHOLDER_IMG, value: 1000 },
  },
  {
    level: 3,
    name: "姜饼村落",
    cols: 4,
    rows: 4,
    price: 448,
    reward: { name: "蜜饯纸鸢", image: PLACEHOLDER_IMG, value: 3000 },
  },
  {
    level: 4,
    name: "木马乐园",
    cols: 5,
    rows: 4,
    price: 1390,
    reward: { name: "琥珀怀表", image: PLACEHOLDER_IMG, value: 10000 },
  },
  {
    level: 5,
    name: "水晶雪国",
    cols: 5,
    rows: 5,
    price: 3544,
    reward: { name: "甜梦成真", image: PLACEHOLDER_IMG, value: 30000 },
  },
];

type GeneratedLevels = {
  levels?: Array<{
    level?: number;
    price?: number;
    reward?: { name?: string; image?: string; value?: number };
  }>;
};

/**
 * 合并 levels.json（由 scripts/moni/update.mjs 从官方接口自动生成）。
 * 网格尺寸（cols/rows）来自常量模块，不随接口变化，因此始终使用本地定义。
 */
export const MONI_LEVELS: MoniLevel[] = BASE_LEVELS.map((base) => {
  const gen = ((generated as GeneratedLevels).levels || []).find((x) => Number(x.level) === base.level);
  if (!gen) return base;
  return {
    ...base,
    price: Number(gen.price) > 0 ? Number(gen.price) : base.price,
    reward: {
      name: gen.reward?.name || base.reward.name,
      image: gen.reward?.image || base.reward.image,
      value: Number(gen.reward?.value) > 0 ? Number(gen.reward?.value) : base.reward.value,
    },
  };
});

/**
 * 各关理论期望（引燃率 p=32%，轮廓线状态压缩 DP 精确解）
 * E 期望点击次数；sd 标准差；median 中位数；oneShot 一次通关率；
 * profitP 单关盈利概率；cost 期望花费；pnl 期望盈亏；rtp 边际返奖率。
 */
export const MONI_EXPECT = [
  { level: 1, e: 3.357393, sd: 1.469, median: 3, oneShot: 0.0906, profitP: 0.5709, cost: 355.88, pnl: -5.88, rtp: 0.9835 },
  { level: 2, e: 3.926061, sd: 1.687, median: 4, oneShot: 0.0552, profitP: 0.4354, cost: 655.65, pnl: -5.65, rtp: 0.9914 },
  { level: 3, e: 4.505611, sd: 1.904, median: 4, oneShot: 0.0338, profitP: 0.5342, cost: 2018.51, pnl: -18.51, rtp: 0.9908 },
  { level: 4, e: 5.093183, sd: 2.096, median: 5, oneShot: 0.0205, profitP: 0.6078, cost: 7079.52, pnl: -79.52, rtp: 0.9888 },
  { level: 5, e: 5.707688, sd: 2.287, median: 6, oneShot: 0.0121, profitP: 0.4985, cost: 20228.05, pnl: -228.05, rtp: 0.9887 },
];

/** 首页横幅作者徽章（沿用 moniqi 的写法，仅供 /moni 使用） */
export const MONI_AUTHOR = {
  uid: "3707010216364902",
  name: "比比啦怖",
  face: "https://i0.hdslb.com/bfs/face/6e63cc802ad7152cec65ffe893a11ee8ece820aa.jpg",
};

export type AnchorInfo = { uid: string; name: string; face: string };

export const DEFAULT_ANCHOR: AnchorInfo = {
  uid: "",
  name: "试试点击设置主播",
  face: "https://i0.hdslb.com/bfs/face/member/noface.jpg",
};
