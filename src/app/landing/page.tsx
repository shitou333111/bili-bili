import type { Metadata } from "next";
import DownloadSection from "./DownloadSection";
import SloganRotator from "./SloganRotator";
import WindowTitleBar from "@/components/WindowTitleBar";
import { APP_NAME, APP_DESCRIPTION } from "@/lib/landing-content";

export const metadata: Metadata = {
  title: `${APP_NAME} · B站直播消费数据分析工具`,
  description: APP_DESCRIPTION,
};

// 页面为纯静态：版本日期与下载计数由客户端组件（DownloadSection）在浏览器中实时拉取，
// 保证 Tauri 构建（output: export）与 Web 部署（standalone）均能正常构建。
const features = [
  {
    title: "消费记录统计",
    desc: "自动抓取送给每位主播的每一笔礼物，按日期、主播等维度长期汇总",
  },
  {
    title: "盲盒、合成活动的盈亏分析",
    desc: "心动盲盒、幸运盲盒、活动盲盒的盈亏统计；合成活动的盈亏与记录明细，一目了然",
  },
  {
    title: "主播数据看板",
    desc: "主播查看收入统计，按日期、粉丝等维度长期汇总。粉丝牌等级水分太大了，粉丝送了你总计多少电池的礼物，更能代表他的支持",
  },
  {
    title: "主播直播间互动工具",
    desc: "礼物展示、礼物特效、入场提示、入场动画、盲盒盈亏查询、庆祝横幅、礼物抽卡、大礼物自动录屏",
  },

  {
    title: "直播模拟器",
    desc: "模拟神豪视角，解锁全部礼物，合成活动畅玩",
  },

  {
    title: "B站 小工具",
    desc: "粉丝清理、粉丝牌清理、多人接力医药费、合成活动“黑抽”",
  },
  {
    title: "多平台",
    desc: "Windows / Android / iOS 三平台客户端随意使用",
  },
  {
    title: "免费",
    desc: "免费使用！不过还是希望大哥大姐们能赞助点服务器开销🧎‍♀️",
  },
  {
    title: "账户安全",
    desc: "建议使用客户端，用户的登录凭证仅在本地存储（包括开发者也拿不到），不会有账号被盗被登录的风险",
  },
  {
    title: "对比其他工具",
    desc: "这个软件并没有售后义务，如果主播有工作需要，可以购买专业软件。实际上作为开发者，看过几个软件的售价，挺良心的",
  },
  {
    title: "意见反馈",
    desc: "个人娱乐项目，起初只是为了给自己和常看的几位主播实现几个功能，后来完善后分享给大家娱乐，BUG满页飞，用户可以在软件内进群反馈",
  },
];

/** 官网「其他功能」：独立公开网页；bg = 对应页面的背景色（形成卡片与页面的对应关系） */
const others: { title: string; path: string; desc: string; bg: string }[] = [
  {
    title: "B瓜黑白榜",
    path: "/hbb",
    desc: "查看心动盲盒、活动盲盒、合成活动的盈亏排行榜，包括用户视角和主播视角。使用本软件的用户，可以上传数据（只是简要盈亏信息）参与。",
    bg: "#d9e9fb",
  },
  {
    title: "城堡榜/合成榜",
    path: "/bao",
    desc: "实时统计全站的浪漫城堡与合成活动最大礼物，按送礼用户与收礼主播排行，支持时间段筛选、历史记录与趋势图。",
    bg: "#fbf4e2",
  },
  {
    // 与软件内「主播」页「其他」tab 的「复活曲截图」打开同一页面（软件内以 iframe 加载 /screenshot）
    title: "复活曲自动截图",
    path: "/screenshot",
    desc: "复活曲倒计时投屏 + 自动截图，直播多人局必备工具。",
    bg: "#eef0fa",
  },
  {
    title: "B瓜医药费",
    path: "/120",
    desc: "服务主播：多人接力PK，快速算出医药费要发在哪些群；拼到最后却没有吃到医药费的主播，可以在这里抽一份小礼物。",
    bg: "#fde7d6",
  },
  {
    title: "B瓜天选红包列表",
    path: "/red",
    desc: "提供发天选和红包的直播间列表，方便点进直播间参与抽奖。但不能自动参与，也不会提供，以防违规。",
    bg: "#ece4e8",
  },
  {
    title: "点歌听",
    path: "/sing",
    desc: "导入你的网易云 / QQ音乐 / 酷狗等歌单，在主播直播间发送「点歌听 歌名」即可点歌；主播也可以设置自己的演唱歌单。",
    bg: "#eef3e4",
  },
  {
    title: "公会主播榜",
    path: "/公会",
    desc: "B站直播活动公会赛道主播榜单，全量收录各公会全部主播，按分数从高到低排名，支持 UID / 昵称搜索。",
    bg: "#e4eef3",
  },
  {
    title: "当前活动素材",
    path: "/sucai",
    desc: "B站直播最新活动消息分享/素材下载，包括盲盒/合成动图等，方便主播用来拉票。",
    bg: "#eef7f7",
  },
  {
    title: "活动模拟器",
    path: "/moniqi",
    desc: "在线试玩最新活动模拟器：工坊类与盲盒类合集，点击即可直接进入游玩。",
    bg: "#f5d54a",
  },
  {
    title: "弹幕共享库",
    path: "/danmu",
    desc: "查看B站直播间近 30 天弹幕，如果粉丝没时间观看爱播，可以事后浏览弹幕快速了解概况。主播扫码登录后自动上传，粉丝凭灯牌权益按直播间或用户搜索。",
    bg: "#e3edf3",
  },
];

export default function LandingPage() {
  return (
    <main
      className="min-h-screen text-[#1f1c17]"
      style={{
        background: "#f5f5f5",
        WebkitUserSelect: "auto",
        userSelect: "auto",
        // Tauri 桌面（decorations:false）：内容避开自绘标题栏（--safe-top 由根布局 SafeAreaStyler 注入）
        paddingTop: "var(--safe-top, 0px)",
      }}
    >
      {/* Tauri 桌面下必须自行渲染标题栏，否则窗口无法拖动/最小化/关闭（统一样式，不带返回按钮）。
          本页是官网首页（bili-bili.icu 内部改写到 /landing），App 内已不再内嵌进入，
          因此不渲染页面内返回条。 */}
      <WindowTitleBar />
      {/* 注意：这里不能用 content-wrapper（其 max-width 跟随 APP 内容宽度 page_max_width，
          会把官网限成 APP 窄栏）。各 section 自带 mx-auto max-w-*，外层保持全宽自适应。 */}
      <div className="w-full px-5 pb-16 pt-6 sm:px-8 sm:pt-10">
        {/* ============ Hero ============ */}
        <section className="flex flex-col items-center pt-4 text-center sm:pt-6">
          {/* 图标 + 标题同一行 */}
          <div className="flex items-center justify-center gap-3 sm:gap-4">
            {/* 图标透明区域保持透明，不添加背景色 */}
            <img
              src="/orig_icon.png"
              alt="B瓜"
              width={72}
              height={72}
              className="h-16 w-16 rounded-[18px] sm:h-20 sm:w-20"
            />
            <h1 className="text-5xl font-bold tracking-tight sm:text-6xl">B瓜</h1>
          </div>
          <p className="mt-3 text-base text-[#6b6b6b] sm:text-lg">
            B站直播数据分析工具
          </p>
          <SloganRotator />
        </section>

        {/* ============ 第一种使用方式：网页端（在安装包下载模块上方） ============ */}
        <section id="web" className="mx-auto mt-12 max-w-4xl scroll-mt-8 sm:mt-16">
          <h2 className="text-center text-2xl font-semibold sm:text-3xl">第一种使用方式：网页端</h2>
          <div className="mt-6 flex flex-col items-center gap-4 rounded-3xl border border-[#ececec] bg-white p-6 shadow-sm sm:p-8">
            <a
              href="https://app.bili-bili.icu/"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full bg-[#1f1c17] px-6 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
            >
              app.bili-bili.icu
            </a>
            <div className="space-y-1.5 text-center text-[16px] leading-6 text-[#6b6b6b]">
              <p>若手机打开网页，先添加到主屏幕，能当APP用。</p>
              <p>推荐第二种方式，下载安装使用，体验好更安全。</p>
              <p>主播功能必须下载安装客户端使用，推荐电脑版。</p>
            </div>
          </div>
        </section>

        {/* ============ 下载安装包（在使用指南上方） ============ */}
        <section id="download" className="mx-auto mt-12 max-w-4xl scroll-mt-8 sm:mt-16">
          <h2 className="text-center text-2xl font-semibold sm:text-3xl">第二种：选择你的设备下载使用</h2>
          <DownloadSection />
        </section>

        {/* ============ 其他功能（在使用指南上方） ============ */}
        <section id="more" className="mx-auto mt-16 max-w-4xl scroll-mt-8 sm:mt-24">
          <h2 className="text-center text-2xl font-semibold sm:text-3xl">其他功能（点击进入）</h2>
          <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {others.map((o) => (
              <a
                key={o.path}
                href={o.path}
                target="_blank"
                rel="noreferrer"
                className="block rounded-3xl border border-[#ececec] p-5 shadow-sm transition-transform hover:-translate-y-1"
                style={{ background: o.bg }}
              >
                <h4 className="text-center text-[15px] font-semibold">{o.title}</h4>
                <p className="mt-2 text-[13px] leading-6 text-[#6b6b6b]">{o.desc}</p>
              </a>
            ))}
          </div>
        </section>

        {/* ============ 使用指南（与上方下载区保持较大间隔） ============ */}
        <section id="guide" className="mx-auto mt-16 max-w-4xl scroll-mt-8 sm:mt-24">
          <h2 className="text-center text-2xl font-semibold sm:text-3xl">使用指南</h2>
          <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <div
                key={f.title}
                className="rounded-3xl border border-[#ececec] bg-white p-5 shadow-sm transition-transform hover:-translate-y-1"
              >
                <h4 className="text-[15px] font-semibold">{f.title}</h4>
                <p className="mt-2 text-[13px] leading-6 text-[#6b6b6b]">{f.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* ============ Footer ============ */}
        <footer className="mx-auto mt-16 max-w-3xl border-t border-[#e7e7e7] pt-8 text-center sm:mt-20">
          <p className="mt-4 text-xs text-[#b0b0b0]">B瓜 · 非官方工具，如有侵权，微信联系 MRI_QA</p>
        </footer>
      </div>
    </main>
  );
}
