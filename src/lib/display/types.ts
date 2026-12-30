/**
 * 展示模块 —— 共享类型定义。
 *
 * 展示模块 = 主窗口（弹幕监听 + 配置持久化） + 展示画布页（/display，直播姬「浏览器源」透明叠加）。
 * 主窗口监听自己直播间弹幕 → 过滤 → 组装 payload → WS 广播；画布页 listen 事件并渲染。
 */

/** 大航海类型（B站 guardType：1=总督 2=提督 3=舰长 0=无） */
export type GuardType = 0 | 1 | 2 | 3;

/** 入场筛选条件 */
export interface EntryFilter {
  /** 是否放行"总督" */
  zongdu: boolean;
  /** 是否放行"提督" */
  tidu: boolean;
  /** 是否放行"舰长" */
  jianzhang: boolean;
  /** 粉丝灯牌等级阈值（>= 该值放行；0 = 不限制） */
  medalLevelThreshold: number;
}

/** 展示画布朝向 */
export type ScreenOrientation = "landscape" | "portrait";

/** 画布元素可移动矩形（左上角坐标 + 等比缩放系数） */
export interface MovableRect {
  /** 元素左上角 X（画布坐标） */
  x: number;
  /** 元素左上角 Y（画布坐标） */
  y: number;
  /** 缩放系数（1=原始大小） */
  scale: number;
}

/** 可编辑布局的元素 ID */
export type LayoutElementId =
  | "infoPanel"
  | "gift"
  | "giftSeparate"
  | "giftEffect"
  | "entry"
  | "anime"
  | "banner"
  | "giftFlip"
  | "pet"
  | "lyric";

/** 画布元素布局：每个元素按朝向各存一套位置（横屏/竖屏独立） */
export interface DisplayLayout {
  /** 信息面板（榜一 / PK任务 / 心动盲盒 横向长条，位于礼物条上方） */
  infoPanel: Record<ScreenOrientation, MovableRect>;
  gift: Record<ScreenOrientation, MovableRect>;
  /** 单独条（突出显示专用礼物条，与常规礼物条并存；仅"单独条"开关开启时使用） */
  giftSeparate: Record<ScreenOrientation, MovableRect>;
  giftEffect: Record<ScreenOrientation, MovableRect>;
  entry: Record<ScreenOrientation, MovableRect>;
  anime: Record<ScreenOrientation, MovableRect>;
  banner: Record<ScreenOrientation, MovableRect>;
  /** 礼物翻卡/礼物抽奖：3D 轮转卡片面板 */
  giftFlip: Record<ScreenOrientation, MovableRect>;
  /** 网易云桌面宠物投影（固定 260×379 基准尺寸） */
  pet: Record<ScreenOrientation, MovableRect>;
  /** 点歌歌词（画布逐字跳动歌词，配合软件内播放；仅歌词开关开启时显示） */
  lyric: Record<ScreenOrientation, MovableRect>;
}

/** 各元素默认位置（横竖屏各一套；首次切入并尚未保存布局时使用）。
 *  anime 默认 {0,0,1} 表示"尚未自定义"：渲染时元素尺寸贴合视频画面（按宽高比在画布内
 *  等比缩放）并在画布中居中；一旦拖动/缩放即保存为绝对坐标（左上角 + 缩放系数）。 */
export const DEFAULT_DISPLAY_LAYOUT: DisplayLayout = {
  infoPanel: {
    // 信息面板：默认置于画布右上角，横向长条（固定 226×44）。
    // 水平/竖直边距与礼物展示等元素保持一致（横屏 60、竖屏 70），主播可在布局编辑中拖动/缩放。
    landscape: { x: 1920 - 226 - 60, y: 60, scale: 1 },
    portrait: { x: 1080 - 226 - 70, y: 70, scale: 1 },
  },
  gift: {
    // 恢复迁移前（960 坐标系）的默认位置：左上角，不水平居中（较此前默认右移、下移各 10px）
    landscape: { x: 60, y: 60, scale: 1 },
    portrait: { x: 70, y: 70, scale: 1 },
  },
  giftSeparate: {
    // 单独条（突出显示专用礼物条）：默认放在常规礼物条正下方（上边距隔开一个条厚 100px + 16px），
    // 避免与常规条重叠；拖动/缩放后按保存坐标自由摆放（横竖屏各一套，与常规条同样记住位置）。
    landscape: { x: 60, y: 176, scale: 1 },
    portrait: { x: 70, y: 186, scale: 1 },
  },
  giftEffect: {
    // {0,0,1} 表示"尚未自定义"：渲染时按特效实际尺寸动态摆放（横屏宽 1/4、距下边界 10%，
    // 竖屏占满宽、距下边界 1/5，均水平居中）；一旦拖动/缩放即保存为绝对坐标。
    landscape: { x: 0, y: 0, scale: 1 },
    portrait: { x: 0, y: 0, scale: 1 },
  },
  entry: {
    // 水平居中（入场提示实际宽度 ≈ 头像56 + gap24 + 昵称28px×字数 + padding64，4字昵称约262px，
    // 按 scale 后的视觉宽度居中；旧基准 320px 偏大导致默认位置偏左），距上边界：横屏 300px、竖屏 440px；
    // 默认大小：横屏 1.8 倍、竖屏 1.6 倍
    landscape: { x: Math.round((1920 - 262 * 1.8) / 2), y: 300, scale: 1.8 },
    portrait: { x: Math.round((1080 - 262 * 1.6) / 2), y: 440, scale: 1.6 },
  },
  anime: {
    landscape: { x: 0, y: 0, scale: 1 },
    portrait: { x: 0, y: 0, scale: 1 },
  },
  banner: {
    // 默认：画布正上方、距上边界 30px。默认布局（x=0/y=30/scale=1 哨兵）下渲染时按按钮
    // 实测宽度动态居中（x=(画布宽-按钮宽×scale)/2），文字多少都自动调整；用户一旦拖动/缩放
    // 即保存绝对坐标，此后按保存的 x/y/scale 自由摆放（不再强制居中）。
    landscape: { x: 0, y: 30, scale: 1 },
    portrait: { x: 0, y: 30, scale: 1 },
  },
  giftFlip: {
    // 礼物翻卡/抽奖：默认置于画布中部偏上、水平居中；舞台基准尺寸 900×560，加粗横幅的外边距
    landscape: { x: Math.round((1920 - 900) / 2), y: 210, scale: 1 },
    portrait: { x: Math.round((1080 - 900) / 2), y: 520, scale: 1 },
  },
  pet: {
    // 网易云宠物：基准 260×379，默认 2.2 倍（572×834）居中
    landscape: { x: Math.round((1920 - 572) / 2), y: Math.round((1080 - 834) / 2), scale: 2.2 },
    portrait: { x: Math.round((1080 - 572) / 2), y: Math.round((1920 - 834) / 2), scale: 2.2 },
  },
  lyric: {
    // 画布歌词（folia 心象）：面板本身就是歌词的实际显示区域（横屏 960×720 / 竖屏 540×640），
    // 不再把整屏设计画布缩放成面板；scale=1 即按设计尺寸 1:1 渲染。
    // 横屏 4:3 接近正方形（宽为画布 1/2、高为画布 2/3）；竖屏宽为画布 1/2、高为画布 1/3。
    // 默认位置：横屏右下角、竖屏右下角；边距与其他画布元素一致（横屏 60 / 竖屏 70）。
    landscape: { x: 1920 - 960 - 60, y: 1080 - 720 - 60, scale: 1 },
    portrait: { x: 1080 - 540 - 70, y: 1920 - 640 - 70, scale: 1 },
  },
};

/** 高级用户自定义入场动画配置（逐用户一份） */
export interface EntryAnimeConfig {
  /** 用户 UID */
  uid: number;
  /** 用户昵称 */
  uname: string;
  /** 用户头像 */
  face: string;
  /** 横屏入场视频文件绝对路径（空 = 未选，回退用竖屏） */
  videoLandscape: string;
  /** 竖屏入场视频文件绝对路径（空 = 未选，回退用横屏） */
  videoPortrait: string;
  /** 是否启用该用户的入场动画 */
  enabled: boolean;
  /** 横屏播放片段：开始秒数（0=从头；与 design 均为 0 时播放整段） */
  landscapeStartSec: number;
  /** 横屏播放片段：结束秒数（0=播到末尾） */
  landscapeEndSec: number;
  /** 竖屏播放片段：开始秒数 */
  portraitStartSec: number;
  /** 竖屏播放片段：结束秒数 */
  portraitEndSec: number;
}

/** 弹幕互动配置 */
export interface DanmakuInteractionConfig {
  /** 模块总开关：关闭后不执行弹幕发送 */
  enabled: boolean;
  /** 弹幕间发送间隔（秒） */
  intervalSec: number;
  /** 多行弹幕文本：每行（或连续多个换行）算作一条弹幕 */
  text: string;
}

/** 盲盒盈亏 · 弹幕查询配置 */
export interface BlindBoxQueryConfig {
  /** 总开关：关闭后不识别查询弹幕、不自动回复 */
  enabled: boolean;
}

/** 点歌听配置（弹幕点歌，不在画布中显示，只通过弹幕回复互动） */
export interface SongRequestConfig {
  /** 总开关：关闭后不识别点歌弹幕、不自动回复 */
  enabled: boolean;
  /** 点歌关键词（必须位于弹幕开头；默认「点歌」） */
  keyword: string;
  /**
   * 播放方式：
   * - netease / qq / kugou / soda：控制本机对应的音乐软件；
   * - inapp：服务器解析音频并代理流式传输，在软件内直接播放。
   */
  platform: "netease" | "qq" | "kugou" | "soda" | "inapp";
  /** 点歌礼物 id（0 = 不校验礼物） */
  giftId: number;
  /** 点歌礼物名称（用于提示文案） */
  giftName: string;
  /** 把网易云桌面宠物投影到画布（需在本机运行 pet-relay 中转服务） */
  petCapture: boolean;
}

/** 画布歌词配置（folia「心象」cadenza 样式 + 默认主题亮色版 Daylight Default） */
export interface LyricConfig {
  /** 画布歌词模块开关（在画布中显示歌词） */
  enabled: boolean;
  /** 未唱文字颜色（#rrggbb） */
  textColor: string;
  /** 已唱高亮文字颜色（#rrggbb） */
  highlightColor: string;
  /** 文字光晕颜色（#rrggbb） */
  glowColor: string;
  /** 歌词背景颜色（#rrggbb） */
  bgColor: string;
  /** 歌词背景透明度（0~1；0 = 完全透明，1 = 不透明） */
  bgOpacity: number;
}

export const DEFAULT_LYRIC_CONFIG: LyricConfig = {
  enabled: false,
  // folia「默认」主题的亮色版 Daylight Default：primaryColor #1c1917 / accentColor #ea580c（橘）
  textColor: "#1c1917",
  highlightColor: "#ea580c",
  glowColor: "#ea580c",
  // Daylight Default backgroundColor #f5f5f4
  bgColor: "#f5f5f4",
  // 默认不透明；可调透明度（0 = 完全透明）
  bgOpacity: 1,
};

/** 画布歌词 · 单个逐字/逐词单元（时间毫秒） */
export interface LyricWord {
  text: string;
  startMs: number;
  endMs: number;
}

/** 画布歌词 · 单行歌词（endMs = 下一行开始时间，超出后停留展示） */
export interface LyricLine {
  startMs: number;
  endMs: number;
  text: string;
  words: LyricWord[];
}

/** 画布歌词轨道（主进程解析后下发；key = 平台:id，换曲即换 key） */
export interface LyricTrackData {
  key: string;
  name?: string;
  /** 是否来自逐字/逐词时间戳（false = 行级歌词按句估算逐字节奏） */
  wordLevel: boolean;
  lines: LyricLine[];
}

/** 画布歌词播放同步（主进程随播放进度低频广播；画布按 at 外推当前时间） */
export interface LyricSyncData {
  key: string;
  /** 采样时刻的播放进度（秒） */
  position: number;
  /** 采样时是否正在播放（false = 暂停冻结） */
  playing: boolean;
  /** 采样时刻的本地时间戳（ms） */
  at: number;
}

/** 礼物特效模块配置 */
export interface GiftEffectConfig {
  /** 模块总开关：关闭后不播放任何礼物特效 */
  enabled: boolean;
  /** 礼物关键字特效开关：开启后弹幕精确匹配礼物名称也播放对应特效 */
  keyword: boolean;
}

/** 横幅模块配置（画布顶部彩虹胶囊按钮 + 面板触发撒花庆祝） */
export interface BannerConfig {
  /** 模块总开关：关闭后画布不显示横幅按钮、撒花特效也不播放 */
  enabled: boolean;
  /** 横幅按钮文字（最多 30 个字；输入中不实时同步，失焦才更新到画布） */
  text: string;
}

/** 信息面板 · 榜一日期类型 */
export type InfoPanelRankKey = "yesterday" | "thisWeek" | "lastWeek" | "thisMonth" | "lastMonth";

/** 信息面板 · 榜一信息（内部各日期可独立勾选） */
export interface InfoPanelRankConfig {
  /** 榜一信息整体开关 */
  enabled: boolean;
  yesterday: boolean;
  thisWeek: boolean;
  lastWeek: boolean;
  thisMonth: boolean;
  lastMonth: boolean;
}

/** 加班机初始时长（分钟）：固定 4 小时，每次应用启动 / 跨天从该值重新开始倒计时。 */
export const OVERTIME_INITIAL_MINUTES = 240;

/** 信息面板 · 加班机（下播倒计时）配置 */
export interface InfoPanelOvertimeConfig {
  /** 加班机开关 */
  enabled: boolean;
  /** 减少时长的礼物 */
  decreaseGiftId: number;
  decreaseGiftName: string;
  decreaseGiftIcon: string;
  /** 每收到 1 个减少礼物扣除的分钟数 */
  decreaseMinutes: number;
  /** 增加时长的礼物 */
  increaseGiftId: number;
  increaseGiftName: string;
  increaseGiftIcon: string;
  /** 每收到 1 个增加礼物增加的分钟数 */
  increaseMinutes: number;
}

/** 信息面板配置：画布上方横向半透明长条，各元素轮换显示 */
export interface InfoPanelConfig {
  /** 模块总开关 */
  enabled: boolean;
  /** 长条背景透明度 0-100（0=全透明，100=不透明） */
  opacity: number;
  /** 每个元素停留显示多少秒后切换到下一个 */
  dwellSeconds: number;
  rank: InfoPanelRankConfig;
  /** PK任务（每日首胜 / 有效场次 / 有效胜场；随机PK时显示对方首胜） */
  pk: boolean;
  /** 心动盲盒（周六~周四显示收集进度，周五显示开盒数/盈亏/城堡/爆率） */
  blindBox: boolean;
  /** 加班机（下播倒计时，送礼增加/减少时长） */
  overtime: InfoPanelOvertimeConfig;
  /** 自定义标语（如提醒 iOS 用户充值），最多 12 个字；为空时不参与轮换 */
  slogan: string;
  /** 自定义标语开关（与其他元素一样可勾选，勾选且内容非空时参与轮换） */
  sloganEnabled: boolean;
  /** 内部迁移标记：已把榜一日期默认值重置为「全部勾选」（不暴露在设置界面） */
  rankAllMigrated?: boolean;
  /** 首胜提醒：未打首胜的随机 PK 最后 20 秒，己方落后且票数低于阈值时在显示条警告 */
  pkFirstWinWarn: boolean;
  /** 首胜提醒 · 己方票数阈值（低于该值才提醒） */
  pkFirstWinWarnVotes: number;
}

/** 榜一日期标签（画布上显示） */
export const INFO_PANEL_RANK_LABELS: Record<InfoPanelRankKey, string> = {
  yesterday: "昨日榜一",
  thisWeek: "本周榜一",
  lastWeek: "上周榜一",
  thisMonth: "本月榜一",
  lastMonth: "上月榜一",
};

/** 信息面板 · 单个榜单第一名 */
export interface InfoPanelRankData {
  key: InfoPanelRankKey;
  uid: number;
  name: string;
  face: string;
}

/** 信息面板 · PK任务数据（随机PK时附带对方首胜状态） */
export interface InfoPanelPkData {
  /** normal=平常（显示自己的有效场次/胜利）；random=随机PK中（改为显示对方首胜） */
  mode: "normal" | "random";
  /** 自己今日首胜是否已完成 */
  selfFirstWin: boolean;
  /** 每日有效PK场次 */
  validNum: number;
  validNeed: number;
  /** 每日有效PK胜利 */
  winNum: number;
  winNeed: number;
  /** 随机PK对手（mode=random 时存在） */
  opponent?: {
    uid: number;
    name: string;
    face: string;
    /** 对方今日首胜是否已完成 */
    firstWin: boolean;
  };
}

/** 信息面板 · 随机 PK 实时战况（来自 PK 弹幕包的 init_info/match_info） */
export interface InfoPanelPkLive {
  /** PK 结束时间（毫秒时间戳） */
  endAt: number;
  /** 己方当前票数 */
  selfVotes: number;
  /** 对方当前票数 */
  oppVotes: number;
}

/** 信息面板 · 心动盲盒数据 */
export interface InfoPanelBlindBoxData {
  /** collect=收集期（周六~周四）；friday=周五开盒；critical=周五暴击任务收集电影票 */
  mode: "collect" | "friday" | "critical";
  /** 暴击任务：奖励文案（如「5倍1~2个」） */
  rewardText?: string;
  /** 心动盲盒 / 暴击任务电影票图标 */
  icon: string;
  /** 收集期 / 暴击任务：当前已收集数量 */
  collected: number;
  /** 收集期 / 暴击任务：目标数量 */
  target: number;
  /** 收集期下一档 / 暴击奖励：爆率倍数（如 "4"） */
  multiple: string;
  /** 收集期下一档 / 暴击奖励：城堡限额 */
  limit: number;
  /** 周五：今日已开盒数量（本地弹幕记录统计） */
  opened: number;
  /** 周五：今日盈亏（电池，本地弹幕记录统计） */
  profit: number;
  /** 周五：今日已开出城堡数量（限额内，本地弹幕记录统计） */
  castleCount: number;
  /** 周五：超出限额额外开出的城堡数量（加红色星号，不占用灰色限额槽位） */
  extraCastleCount?: number;
  /** 周五：按时间顺序排列的城堡槽位（opened=限额内已开；empty=未开；extra=超出限额加星号） */
  castleSlots?: Array<"opened" | "empty" | "extra">;
  /** 周五：城堡图标 */
  castleImg: string;
}

/** 信息面板 · 加班机数据（下播倒计时） */
export interface InfoPanelOvertimeData {
  /** 剩余时长（分钟；0 表示已到点） */
  remainMinutes: number;
}

/** 信息面板 · 画布渲染数据（主进程定时/事件触发拉取后下发） */
export interface InfoPanelData {
  ranks: InfoPanelRankData[];
  pk: InfoPanelPkData | null;
  blindBox: InfoPanelBlindBoxData | null;
  overtime: InfoPanelOvertimeData | null;
  /** 随机 PK 实时战况（不在 PK 中为 null） */
  pkLive: InfoPanelPkLive | null;
}

/** 默认信息面板配置 */
export const DEFAULT_INFO_PANEL_CONFIG: InfoPanelConfig = {
  enabled: false,
  opacity: 50,
  dwellSeconds: 10,
  rank: {
    enabled: true,
    yesterday: true,
    thisWeek: true,
    lastWeek: true,
    thisMonth: true,
    lastMonth: true,
  },
  rankAllMigrated: true,
  pkFirstWinWarn: true,
  pkFirstWinWarnVotes: 1000,
  pk: true,
  blindBox: true,
  slogan: "",
  sloganEnabled: true,
  overtime: {
    enabled: true,
    decreaseGiftId: 35206,
    decreaseGiftName: "幸运盲盒",
    decreaseGiftIcon:
      "https://s1.hdslb.com/bfs/live/d9bf4b2234e854b0badbd509edf59b5bf0361b7f.png",
    decreaseMinutes: 10,
    increaseGiftId: 32251,
    increaseGiftName: "心动盲盒",
    increaseGiftIcon:
      "https://s1.hdslb.com/bfs/live/38f645d811537b50873718cecbfd84cd28af50ed.png",
    increaseMinutes: 10,
  },
};

/** 礼物翻卡/抽奖 · 单个选项：文字 + 可选图片（data URL） */
export interface GiftFlipOption {
  /** 选项文字（最多 10 个字） */
  text: string;
  /** 该选项的图片（data URL；空 = 该卡片使用纯色底） */
  image: string;
}

/** 选项数量上下限（面板据此限制增删） */
export const GIFT_FLIP_MIN_OPTIONS = 4;
export const GIFT_FLIP_MAX_OPTIONS = 20;
/** 选项文字最大字数 */
export const GIFT_FLIP_MAX_TEXT_LEN = 10;

/** 礼物翻卡动画分镜阶段（画布/面板预览共用；idle = 待机 3D 轮转）。
 *  spin：旋转到目标卡 → flash：目标卡闪烁 → pop：卡牌放大飘到画布中心（露卡背）
 *  → flip：翻面揭晓 → hold：停留展示 → restore：收起复位。 */
export type GiftFlipPhase = "idle" | "spin" | "flash" | "pop" | "flip" | "hold" | "restore";

/** 默认选项模板（6 项，含 3 奖励 3 惩罚，主播可在面板中自由改写/增删） */
export const DEFAULT_GIFT_FLIP_OPTIONS: GiftFlipOption[] = [
  { text: "奖励一", image: "" },
  { text: "奖励二", image: "" },
  { text: "奖励三", image: "" },
  { text: "惩罚一", image: "" },
  { text: "惩罚二", image: "" },
  { text: "惩罚三", image: "" },
];

/** 礼物翻卡/礼物抽奖模块配置 */
export interface GiftFlipConfig {
  /** 模块总开关：关闭后画布不显示轮盘，收到触发礼物也不翻卡 */
  enabled: boolean;
  /** 触发礼物 gift_id（0 = 未设置） */
  giftId: number;
  /** 触发礼物名称 */
  giftName: string;
  /** 触发礼物图标 URL（选中后替换轮盘中心的图片） */
  giftImg: string;
  /** 触发所需礼物数量（每位粉丝独立累计，累计满一次即为其触发一张翻卡） */
  giftCount: number;
  /** 选项列表（GIFT_FLIP_MIN_OPTIONS ~ GIFT_FLIP_MAX_OPTIONS 项） */
  options: GiftFlipOption[];
  /** 待机（未触发）时是否在卡片上显示选项文字：开启=文字叠加在图片/纯色卡片上；
   *  关闭=待机只显示图片/纯色卡片（翻牌揭晓时无论开关都会显示文字）。默认关闭。 */
  showText: boolean;
  /** 图片与选项固定：开启=图片/纯色卡与文字选项一一对应且每局不变；
   *  关闭=每局随机洗牌打乱图片与选项的对应关系。默认开启。 */
  lockMapping: boolean;
}

/** 入场冷却时长选项（B 站对同一用户的重复入场本身有去重/冷却，"bilibili" = 本地不额外冷却） */
export type EntryCooldownOption = "bilibili" | "30min" | "1h" | "10h";

/** 各冷却选项对应的毫秒数（bilibili = 0：不设本地冷却，完全跟随 B 站自身的入场去重） */
export const ENTRY_COOLDOWN_MS: Record<EntryCooldownOption, number> = {
  bilibili: 0,
  "30min": 30 * 60_000,
  "1h": 60 * 60_000,
  "10h": 10 * 60 * 60_000,
};

/** 入场提示 · 粒子聚散方式："center" = 自研「四面八方（中心）聚散」；"lr" = 原库实现（左右聚散） */
export type EntryParticleMode = "center" | "lr";

/** 入场提示配色：badge 底色渐变（起点→终点）与粒子取色共用同一组色（粒子颜色即 badge 像素色），
 *  昵称为单一颜色（默认纯白）。三色均为 #rrggbb。 */
export interface EntryColors {
  /** badge / 粒子渐变起始色（左端） */
  start: string;
  /** badge / 粒子渐变结束色（右端） */
  end: string;
  /** 昵称字体颜色（单一颜色） */
  name: string;
}

/** 默认入场配色：与改造前的红橙黄渐变完全一致（hsl(0,90%,60%)→hsl(60,90%,60%)，
 *  两端等亮度、中点在 sRGB 线性混合下恰为 hsl(30,90%,60%)），昵称默认纯白。 */
export const DEFAULT_ENTRY_COLORS: EntryColors = {
  start: "#f53d3d",
  end: "#f5f53d",
  name: "#ffffff",
};

/** 入场提示样本（官方入场动画的昵称模板用）：昵称前后的前置语/后置语与三段文字颜色。
 *  默认「欢迎」+ 昵称 +「光临」，前置/后置浅紫、昵称黑色。 */
export interface EntrySampleConfig {
  /** 前置语（昵称前的固定文字） */
  prefix: string;
  /** 后置语（昵称后的固定文字） */
  suffix: string;
  /** 前置语颜色 */
  prefixColor: string;
  /** 昵称颜色 */
  nameColor: string;
  /** 后置语颜色 */
  suffixColor: string;
}

export const DEFAULT_ENTRY_SAMPLE: EntrySampleConfig = {
  prefix: "欢迎",
  suffix: "光临",
  prefixColor: "#c4b5fd",
  nameColor: "#000000",
  suffixColor: "#c4b5fd",
};

/** 合法 #rrggbb / #rgb 色值判定（配置容错与拾色板共用） */
export function isHexColor(v: unknown): v is string {
  return typeof v === "string" && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim());
}

/** 入场动画 · 整体透明度档位：「不透明」= 视频完全不透明；轻 / 中 / 重逐级更透明（重 = 透出下层直播画面最多）。
 *  除「不透明」外透明度按椭圆区域径向分布：中心最实、越往周边越透明，替代旧的「视频边缘羽化」。 */
export type AnimeOpacity = "opaque" | "light" | "medium" | "heavy";

/** 各透明度档位对应的 alpha：center = 中心（椭圆圆心）不透明度，edge = 周边（四角）不透明度。
 *  中间按椭圆径向线性插值，故越往周边 alpha 越小、越透明；「不透明」两值均为 1（整幅不做透明）。 */
export const ANIME_OPACITY_ALPHA: Record<AnimeOpacity, { center: number; edge: number }> = {
  opaque: { center: 1, edge: 1 },
  light: { center: 1, edge: 0.95 },
  medium: { center: 0.95, edge: 0.9 },
  heavy: { center: 0.9, edge: 0.85 },
};

/** 合法透明度档位判定（配置容错与画布消息共用；档位集合只在 ANIME_OPACITY_ALPHA 定义一处） */
export function isAnimeOpacity(v: unknown): v is AnimeOpacity {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(ANIME_OPACITY_ALPHA, v);
}

/** 入场动画 · 结尾的头像昵称显示方式：
 *  none = 无（动画结束不加额外头像和昵称）；fade = 渐显渐隐（头像+昵称同步渐显渐隐）；
 *  portal = 奇异博士传送门（火圈+头像渐显）；rainbow = 彩虹圈（彩色光环旋转，头像+昵称
 *  从小到大单调放大后渐隐）；curtain = 黑幕闭合（系统原结尾方式）。 */
export type AnimeEnding = "none" | "fade" | "portal" | "rainbow" | "curtain";

/** 合法结尾方式判定（配置容错与画布消息共用） */
export function isAnimeEnding(v: unknown): v is AnimeEnding {
  return v === "none" || v === "fade" || v === "portal" || v === "rainbow" || v === "curtain";
}

/** 入场动画 · 开场方式：
 *  none = 无（视频直接显示，无额外开场）；fade = 渐显（透明度从中间值渐变到整体透明档位的最终值）；
 *  ellipse = 椭圆拓展（椭圆由中心向外扩散显现，同时整层由内向外的渐显叠加 —— 原「椭圆渐显」的效果，
 *            选项名保持「椭圆拓展」以兼容旧配置）。 */
export type AnimeOpening = "none" | "fade" | "ellipse";

/** 合法开场方式判定（配置容错与画布消息共用） */
export function isAnimeOpening(v: unknown): v is AnimeOpening {
  return v === "none" || v === "fade" || v === "ellipse";
}

/** 礼物展示条宽度档位：短 = 3 个礼物位（默认）/ 中 = 4 / 长 = 5。仅改变条长（沿滚动轴），
 *  条厚（垂直方向）不变，整体缩放仍在画布中调整。 */
export type GiftBarWidth = "short" | "medium" | "long";

/** 各宽度档位对应的礼物位数（沿滚动轴可容纳的图标数） */
export const GIFT_BAR_SLOTS: Record<GiftBarWidth, number> = {
  short: 3,
  medium: 4,
  long: 5,
};

/** 合法宽度档位判定 */
export function isGiftBarWidth(v: unknown): v is GiftBarWidth {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(GIFT_BAR_SLOTS, v);
}

/** 礼物展示时间范围：本场直播（B瓜打开时间与本次开播时间取较晚者）/ 最近一周（今天 + 前 6 天） */
export type GiftRange = "session" | "week";

/** 合法时间范围判定 */
export function isGiftRange(v: unknown): v is GiftRange {
  return v === "session" || v === "week";
}

/** 自定义感谢语最大字数（按 Unicode 字符计，避免截断 emoji） */
export const GIFT_SUMMARY_THANKS_MAX = 20;

/** 礼物总结卡片配置（展示页「收到的礼物展示」卡片底部） */
export interface GiftSummaryCardConfig {
  /** 页面透明：true=透明背景；false（默认）=不透明，使用灰白色卡片底 */
  transparent: boolean;
  /** 是否显示霓虹彩虹边框（含下播撒花时的旋转流动动画），默认显示 */
  rainbowBorder: boolean;
  /** 是否在卡片顶部显示主播头像与昵称 */
  showAnchor: boolean;
  /** 是否在主播信息后显示礼物日期（跨天时显示范围，结束日期省略年份） */
  showDate: boolean;
  /** 是否显示所有礼物的汇总信息（送礼人数 / 礼物种类数 / 总金额，单位电池） */
  showSummary: boolean;
  /** 是否在卡片底部显示感谢语（取消勾选时不显示，无论是否有感谢词内容） */
  showThanks: boolean;
  /** 卡片底部自定义感谢语（留空不显示，限 20 字） */
  thanks: string;
}

export const DEFAULT_GIFT_SUMMARY_CONFIG: GiftSummaryCardConfig = {
  transparent: false,
  rainbowBorder: true,
  showAnchor: true,
  showDate: true,
  showSummary: true,
  showThanks: true,
  thanks: "",
};

/** 醒目留言（SC）按价位对应的圆形纯色背景色。阈值单位 = 电池。
 *  低于 500 / 500-999 / 1000-4999 / 5000-9999 / 10000-19999 / >=20000。 */
export function scBackgroundColor(battery: number): string {
  if (battery >= 20000) return "#AC1933";
  if (battery >= 10000) return "#E54D4C";
  if (battery >= 5000) return "#E09345";
  if (battery >= 1000) return "#E3B52B";
  if (battery >= 500) return "#447C9D";
  return "#2960B2";
}

/** 展示模块整体配置（持久化到 <dataDir>/uid_<mid>/display-config.json，按账号分开） */
export interface DisplayConfig {
  /** 画布朝向（横屏 1920x1080 / 竖屏 1080x1920） */
  screenOrientation: ScreenOrientation;
  /** 模块1 · 入场提示 开关 */
  entry: boolean;
  /** 模块1 · 入场提示粒子聚散方式（面板开关，默认"center"=中心聚散） */
  entryParticleMode: EntryParticleMode;
  /** 模块1 · 入场提示配色（badge 底色渐变 + 粒子取色同源 + 昵称单色；面板「设置颜色」模态框编辑） */
  entryColors: EntryColors;
  /** 模块1 · 入场提示形式："particle"=粒子聚散（默认），或 admin「官方入场提示」中某项的 id */
  entryStyle: string;
  /** 模块1 · 官方入场动画的昵称样本表：key = 官方动画 id（每项独立保存，互不覆盖；
   *  表中缺失的动画使用 DEFAULT_ENTRY_SAMPLE）。与粒子入场提示的配色完全独立。 */
  entrySamples: Record<string, EntrySampleConfig>;
  /** 信息面板（榜一 / PK任务 / 心动盲盒，位于礼物展示上方） */
  infoPanel: InfoPanelConfig;
  /** 模块2 · 收到的礼物展示 开关 */
  gift: boolean;
  /** 模块3 · 高级用户自定义入场动画 开关 */
  anime: boolean;
  /** 模块4 · 礼物特效（收到带特效的礼物时在画布播放） */
  giftEffect: GiftEffectConfig;
  /** 模块5 · 横幅（画布顶部横幅按钮 + 撒花庆祝，放在入场动画模块下面） */
  banner: BannerConfig;
  /** 模块6 · 礼物翻卡/礼物抽奖（3D 轮转卡片，送礼达标触发翻卡） */
  giftFlip: GiftFlipConfig;
  /** 入场筛选 */
  entryFilter: EntryFilter;
  /** 入场冷却时长（同一用户距上次触发不足该间隔时不再触发入场特效） */
  entryCooldown: EntryCooldownOption;
  /** 各用户上次触发入场特效的时间戳（uid → ms，本地记录，随本配置文件持久化） */
  entryLastSeen: Record<string, number>;
  /** 入场动画冷却时长（与入场提示同款选项，但独立判定、独立记录） */
  animeCooldown: EntryCooldownOption;
  /** 各用户上次触发动画的时间戳（uid → ms，本地记录，随本配置文件持久化） */
  animeLastSeen: Record<string, number>;
  /** 入场动画整体透明度档位（持久化的是档位字符串而非 alpha 数值，重开后按档位还原；
   *  除「不透明」外按椭圆区域径向分布，中心最实、越往周边越透明，可透出下层直播画面；
   *  闭幕黑幕形状不变、整体均匀套用该档位的中心不透明度） */
  animeOpacity: AnimeOpacity;
  /** 入场动画视频左右边缘羽化强度（0=关闭，1-40 = 每侧透明渐变宽度百分比） */
  animeFeatherH: number;
  /** 入场动画视频上下边缘羽化强度（0=关闭，1-40 = 每侧透明渐变宽度百分比） */
  animeFeatherV: number;
  /** 入场动画声音开关：true=有声音（解除静音），false=静音；默认静音（兼容浏览器/CEF 无声自动播放限制）。
   *  面板「声音」开关与画布预览右下角静音按钮共享同一状态。 */
  animeMuted: boolean;
  /** 入场动画 · 结尾的头像昵称显示方式（无 / 渐显渐隐 / 奇异博士传送门 / 黑幕闭合），默认传送门 */
  animeEnding: AnimeEnding;
  /** 入场动画 · 开场方式（无 / 渐显 / 椭圆拓展），默认渐显 */
  animeOpening: AnimeOpening;
  /** 礼物单价阈值（元），单价 > 该值的礼物才显示 */
  giftPriceThreshold: number;
  /** 礼物展示时间范围：本场 / 最近一周 */
  giftRange: GiftRange;
  /** 礼物展示条方向：横条（礼物从右到左滚动）/ 竖条（礼物从下到上滚动） */
  giftBarOrientation: "horizontal" | "vertical";
  /** 礼物展示条宽度档位（短 3 位 / 中 4 位 / 长 5 位；条厚不变，整体缩放仍在画布中调整） */
  giftBarWidth: GiftBarWidth;
  /** 礼物总结卡片配置（选项 + 自定义感谢语） */
  giftSummary: GiftSummaryCardConfig;
  /** 单独条开关：开启后突出显示的礼物在画布上单独占一条（与常规礼物条并存），
   *  关闭时突出显示仍替换常规礼物条内容。 */
  giftSeparateBar: boolean;
  /** 礼物 badge（展示条毛玻璃底）透明度 0-100（100 = 原观感，0 = 底色/边框/阴影全透明） */
  giftBadgeOpacity: number;
  /** 高级用户入场动画名单 */
  animeList: EntryAnimeConfig[];
  /** 弹幕互动 */
  danmaku: DanmakuInteractionConfig;
  /** 画布元素布局（gift/entry 各按朝向一套，主进程持久化 + WS 下发） */
  layout: DisplayLayout;
  /** 盲盒盈亏 · 弹幕查询 */
  blindBoxQuery: BlindBoxQueryConfig;
  /** 点歌听（弹幕点歌，不显示在画布上） */
  songRequest: SongRequestConfig;
  /** 画布歌词（配合点歌听软件内播放，在画布上逐字跳动显示歌词） */
  lyric: LyricConfig;
}

/** 画布各模块显示开关（主进程随配置变化实时广播，浏览器源据此即时显隐元素）。
 *  已无独立"总开关"：master 由各画布显示子模块派生（见 config.ts displayMaster），
 *  master=false 时浏览器源整体不渲染任何内容（显示空白）。 */
export type DisplayFlags = {
  /** 派生总开关：任一画布显示子模块（礼物展示/礼物特效/入场提示/入场动画/横幅）开启即为 true */
  master: boolean;
  /** 信息面板开关（从 DisplayConfig.infoPanel.enabled 派生） */
  infoPanel: boolean;
  entry: boolean;
  gift: boolean;
  anime: boolean;
  /** 礼物特效模块开关（从 DisplayConfig.giftEffect.enabled 派生） */
  giftEffect: boolean;
  /** 横幅模块开关（从 DisplayConfig.banner.enabled 派生） */
  banner: boolean;
  /** 礼物翻卡/抽奖模块开关（从 DisplayConfig.giftFlip.enabled 派生） */
  giftFlip: boolean;
  /** 网易云宠物投影开关（从 DisplayConfig.songRequest.petCapture 派生） */
  pet: boolean;
  /** 画布歌词模块开关（点歌听主开关与歌词开关同时开启才为 true） */
  lyric: boolean;
};

/** 默认展示配置 */
export const DEFAULT_DISPLAY_CONFIG: DisplayConfig = {
  screenOrientation: "landscape",
  // 各模块开关默认状态：入场提示 / 收到的礼物展示 / 入场动画 / 礼物特效 默认关闭，
  // 盲盒盈亏弹幕查询默认开启，弹幕互动默认关闭
  entry: false,
  entryParticleMode: "center", // 默认「中心聚散」（自研四面八方聚散）
  entryColors: DEFAULT_ENTRY_COLORS, // 默认红橙黄渐变 + 白色昵称（与改造前一致）
  entryStyle: "particle", // 默认粒子聚散（可选 admin 中定义的官方入场提示 id）
  entrySamples: {}, // 官方入场动画样本表（key=动画 id），新动画自动用默认样本
  infoPanel: DEFAULT_INFO_PANEL_CONFIG,
  gift: false,
  anime: false,
  giftEffect: {
    enabled: false,
    keyword: false,
  },
  banner: {
    enabled: false,
    text: "欢迎来到直播间",
  },
  giftFlip: {
    enabled: false,
    giftId: 0,
    giftName: "",
    giftImg: "",
    giftCount: 1,
    options: DEFAULT_GIFT_FLIP_OPTIONS,
    showText: false,
    lockMapping: true,
  },
  entryFilter: {
    zongdu: false,
    tidu: false,
    jianzhang: false,
    medalLevelThreshold: 31,
  },
  entryCooldown: "bilibili",
  entryLastSeen: {},
  animeCooldown: "bilibili",
  animeLastSeen: {},
  animeOpacity: "light", // 整体透明度默认「轻」
  animeFeatherH: 0, // 左右边缘羽化默认关闭
  animeFeatherV: 5, // 上下边缘羽化默认强度（0=关闭）
  animeMuted: true, // 入场动画默认静音（兼容浏览器/CEF 无声自动播放限制）
  animeEnding: "portal", // 结尾头像昵称默认「奇异博士传送门」
  animeOpening: "fade", // 开场方式默认「渐显」
  giftPriceThreshold: 100, // 电池（默认 100 电池）
  giftRange: "week", // 默认最近一周
  giftBarOrientation: "horizontal", // 默认横条（礼物从右到左滚动）
  giftBarWidth: "medium", // 默认中（4 个礼物位）
  giftSummary: DEFAULT_GIFT_SUMMARY_CONFIG,
  giftSeparateBar: false, // 默认关闭：突出显示替换常规礼物条内容
  giftBadgeOpacity: 100, // 默认 100 = 原观感（底色/边框/阴影不缩放）
  animeList: [],
  layout: DEFAULT_DISPLAY_LAYOUT,
  danmaku: {
    enabled: false,
    intervalSec: 300, // 默认 5 分钟
    text: "",
  },
  blindBoxQuery: {
    enabled: true, // 默认开启：开播即识别查询弹幕并自动回复
  },
  songRequest: {
    enabled: false, // 默认关闭：需要在展示页「点歌听」卡片中开启
    keyword: "点歌听",
    // 默认「软件内」：不依赖本机闭源音乐软件，也能精确播放其他平台的歌
    platform: "inapp",
    giftId: 0,
    giftName: "",
    petCapture: false,
  },
  lyric: DEFAULT_LYRIC_CONFIG,
};

/** 入场事件（达标用户进入直播间） */
export interface DisplayEntryPayload {
  uid: number;
  uname: string;
  face: string;
  guardType: GuardType;
  /** 当前佩戴的粉丝灯牌等级（无灯牌为 0） */
  medalLevel: number;
}

/** 礼物展示项中的送礼粉丝 */
export interface DisplayGiftFan {
  uid: number;
  uname: string;
  /** 头像 URL（可能为空） */
  face: string;
  /** 该粉丝近一周送该礼物的数量 */
  count: number;
}

/** 礼物展示项 */
export interface DisplayGiftItem {
  giftId: number;
  giftName: string;
  /** 单价（电池） */
  price: number;
  /** 近一周累计数量 */
  count: number;
  /** 礼物图标 URL */
  img: string;
  /** 醒目留言（SC）：存在时表示该项为 SC（无图标），值为该条 SC 的电池数，
   *  礼物位以圆形纯色背景 + "SC"/电池数 两行文字呈现（背景色按价位取 scBackgroundColor）。 */
  scBattery?: number;
  /** 送礼粉丝列表（按数量降序；可能为空/缺失 = 旧数据） */
  fans?: DisplayGiftFan[];
}

/** 新到礼物标记：真实收到一个达标礼物时随 gift 事件附带（配置变更重发清单不带此字段，
 *  不触发动画）。画布据此播放"礼物图标从画布中心飘入礼物条并被吸收"的动画。 */
export interface DisplayGiftArrival {
  giftId: number;
  giftName: string;
  /** 礼物图标 URL（空则不触发飘入动画） */
  img: string;
  /** 本次送礼的礼物单价（电池） */
  priceBattery: number;
}

/** 礼物突出显示选择：giftId → 选中展示的 uid 列表（顺序 = 循环顺序） */
export type GiftHighlight = Record<number, number[]>;

/** 礼物特效配套 JSON 配置（B站特效视频内含 rgbFrame 画面区 + aFrame 灰度透明区，
 *  由画布侧按 AlphaVideoPlayer 的处理方式合成 alpha 通道）。字段与模拟器 EffectConfig 一致。 */
export interface GiftEffectFrameConfig {
  info: {
    /** 透明区矩形 [x, y, w, h]（取 R 通道作为 alpha） */
    aFrame: [number, number, number, number];
    /** 画面区矩形 [x, y, w, h] */
    rgbFrame: [number, number, number, number];
    f: number;
    fps: number;
    videoW: number;
    videoH: number;
    w: number;
    h: number;
    scale: number;
    align: number;
    custom: number;
    v: number;
  };
}

/** 官方入场提示（B站入场动画）：视频 + 配套 JSON，admin 页「官方入场提示」模块维护 */
export interface OfficialEntryStyle {
  /** 唯一 id（存入 DisplayConfig.entryStyle 作为选中标识） */
  id: string;
  /** 展示名称（面板单选项文字） */
  name: string;
  /** 特效视频地址（B站 web_mp4 直链） */
  video: string;
  /** 配套 JSON 地址（web_mp4_json：info 动画/透明区 + src/frame 模板区） */
  json: string;
}

/** 入场动画 JSON · 模板元素定义（src[]：txt 文本 / img 图片） */
export interface EntryTemplateSrc {
  /** 元素 id（frame[].obj 按 srcId 引用） */
  srcId: string;
  /** 元素类型：txt=文本（昵称等动态文字）/ img=图片 */
  srcType: string;
  /** 资源标签（B站内部素材标识，如 live.wealth.upgrade.animation.level） */
  srcTag?: string;
  /** txt 颜色（#RRGGBB） */
  color?: string;
  /** 文本样式（b=加粗等） */
  style?: string;
  /** 元素宽/高（像素，RGB 画面区坐标系） */
  w?: number;
  h?: number;
}

/** 入场动画 JSON · 模板元素逐帧布局（i=视频帧号（0 基），可乱序且稀疏：取 <= 当前帧的最大 i） */
export interface EntryTemplateFrame {
  /** 帧号（对应视频第 i 帧，0 基） */
  i: number;
  /** 该帧上的元素布局（按 z 叠放） */
  obj: Array<{
    /** 元素在 RGB 画面区中的矩形 [x,y,w,h]（绘制位置；输出坐标 = 该矩形 × info.scale） */
    frame: [number, number, number, number];
    /** 元素遮罩在视频中的矩形 [x,y,w,h]（绝对视频坐标，位于 RGB 区右侧的遮罩带；白=可见）。
     *  尺寸与 frame 不一定相同 → 采样时需拉伸到 frame。缺省 = 无遮罩。 */
    mFrame?: [number, number, number, number];
    srcId: string;
    /** 叠放层级（小的在下） */
    z?: number;
  }>;
}

/** 入场动画配套 JSON（三部分：info=动画+透明度、attr=全局属性、src+frame=模板） */
export interface EntryEffectConfig {
  /** 动画信息（rgbFrame 画面区 + aFrame 透明区，与礼物特效同构） */
  info: GiftEffectFrameConfig["info"];
  /** 全局属性（如 live.backgroundcolor；可缺省） */
  attr?: Record<string, unknown>;
  /** 模板元素定义（缺省 = 无模板，昵称按默认区域绘制） */
  src?: EntryTemplateSrc[];
  /** 模板元素逐帧布局（缺省 = 无模板） */
  frame?: EntryTemplateFrame[];
}

/** 随入场事件下发的官方动画（服务端按当前选中项解析 + 加载 JSON） */
export interface EntryOfficialPayload {
  /** 动画定义（视频/JSON 地址与名称） */
  style: OfficialEntryStyle;
  /** 实际播放地址：命中本地缓存时为 /api/video?p=<本地绝对路径>，否则为 CDN 直链（画布用） */
  video: string;
  /** 主窗口内预览用地址：本地文件经 blob URL（同源，canvas 可读像素合成）；无缓存时回落 video */
  previewVideo?: string;
  /** 配套 JSON（加载失败为 null → 退化为整段绘制、无昵称模板） */
  config: EntryEffectConfig | null;
}

/** 主窗口 → 展示窗口 事件 payload（channel: "display-event"） */
export type DisplayEvent =
  | {
      type: "entry";
      user: DisplayEntryPayload;
      /** 官方入场动画（entryStyle 选中官方项时携带；缺省 = 粒子聚散） */
      official?: EntryOfficialPayload;
    }
  | {
      type: "anime";
      user: { uid: number; uname: string; face: string };
      videoSrc: string;
      /** 播放起始秒数（用于媒体片段；0=从头） */
      startSec: number;
      /** 播放结束秒数（0=播到末尾；配合 startSec 实现选段播放） */
      endSec: number;
    }
  | {
      type: "giftEffect";
      giftId: number;
      giftName: string;
      /** 特效视频地址（B站 web_mp4 直链） */
      videoSrc: string;
      /** 配套 JSON 配置（缺失时退化为整段绘制） */
      config: GiftEffectFrameConfig | null;
    }
  | { type: "gift"; gifts: DisplayGiftItem[]; arrived?: DisplayGiftArrival }
  | {
      /** 礼物翻卡：触发一次翻卡动画，选中 optionIndex（选项配置由 init/配置消息下发） */
      type: "giftFlip";
      /** 本次翻卡的序号（画布回执 giftFlipDone 时回传，避免多端重复回执被重复记账） */
      seq: number;
      /** 本次翻卡归属的粉丝（送礼达标的观众） */
      fan: { uid: number; uname: string; face: string };
      /** 命中的选项下标（0 起） */
      optionIndex: number;
    };