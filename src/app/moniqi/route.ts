import { NextResponse } from "next/server";
import { readAdminConfig, type SimulatorActivityConfig } from "@/lib/admin-config";
import { readSimulatorClicks, type SimulatorClickMap } from "@/lib/simulator-clicks";
import { faceThumb } from "@/lib/face-thumb";

export const dynamic = "force-dynamic";

/** 模拟器作者（B站）：横幅徽章展示头像/昵称，并链接其个人空间 */
const AUTHOR_UID = "3707010216364902";
const AUTHOR_SPACE = `https://space.bilibili.com/${AUTHOR_UID}`;
/** 徽章链接：作者个人空间的动态页 */
const AUTHOR_DYNAMIC = `${AUTHOR_SPACE}/dynamic`;
/** 接口不可用时的兜底作者信息（与 card 接口一致） */
const AUTHOR_FALLBACK = {
  name: "比比啦怖",
  face: "https://i0.hdslb.com/bfs/face/6e63cc802ad7152cec65ffe893a11ee8ece820aa.jpg",
};

type AuthorInfo = { name: string; face: string };

/** 作者信息内存缓存（1 小时），避免每次打开页面都请求 B站 */
let authorCache: { at: number; info: AuthorInfo } | null = null;

async function readAuthor(): Promise<AuthorInfo> {
  if (authorCache && Date.now() - authorCache.at < 60 * 60 * 1000) return authorCache.info;
  try {
    const res = await fetch(`https://api.bilibili.com/x/web-interface/card?mid=${AUTHOR_UID}`, {
      cache: "no-store",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Referer: "https://space.bilibili.com/",
      },
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: { card?: { name?: unknown; face?: unknown } } };
      const name = String(json?.data?.card?.name ?? "").trim();
      const face = String(json?.data?.card?.face ?? "").trim();
      if (name) {
        const info: AuthorInfo = { name, face: face || AUTHOR_FALLBACK.face };
        authorCache = { at: Date.now(), info };
        return info;
      }
    }
  } catch {
    /* 网络异常 → 用兜底信息 */
  }
  return AUTHOR_FALLBACK;
}

/** HTML 转义（文本节点） */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 属性值转义（含单引号，便于内联 background-image） */
function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/`/g, "");
}

/** 活动计数 key：优先 id，缺省回退网址（与点击接口、公开 API 保持一致） */
function activityKey(a: SimulatorActivityConfig): string {
  return a.id || a.urlTemplate;
}

/** 替换网址里的 {room_id} / {uid} 占位符（客户端会透传当前直播间与用户） */
function fillUrlParams(url: string, roomId: string, uid: string): string {
  let out = url;
  if (roomId) out = out.replace(/\{room_id\}/g, roomId);
  if (uid) out = out.replace(/\{uid\}/g, uid);
  return out;
}

/** 目录卡片：缩略图 = 活动内页面 iframe，底部同一行显示名称与全局点击次数 */
function cardHtml(a: SimulatorActivityConfig, clicks: SimulatorClickMap): string {
  const key = activityKey(a);
  const count = clicks[key] ?? 0;
  const title = a.title || "未命名活动";
  const bg = a.entryImage ? ` style="background-image:url('${escapeAttr(a.entryImage)}')"` : "";
  return (
    `<button type="button" class="card" data-key="${escapeAttr(key)}"${bg}>` +
    `<span class="thumb"><iframe src="${escapeAttr(a.urlTemplate)}" title="${escapeAttr(title)}" ` +
    `loading="lazy" scrolling="no" tabindex="-1" aria-hidden="true"></iframe></span>` +
    `<span class="meta"><span class="name">${escapeHtml(title)}</span>` +
    `<span class="count"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>` +
    `<span class="num" data-n="${count}">${count}</span></span></span>` +
    `</button>`
  );
}

type PageData = {
  acts: SimulatorActivityConfig[];
  homeActs: SimulatorActivityConfig[];
  clicks: SimulatorClickMap;
  author: AuthorInfo;
  /** 初始视图：home / all / play */
  initial: "home" | "all" | "play";
  playAct?: SimulatorActivityConfig;
};

/**
 * 页面骨架（自包含 HTML + 原生 JS）：
 *   - home：admin 勾选「首页显示」的活动，顶部选项卡切换，同时只显示一个活动窗口；
 *   - all：「所有模拟器」目录，工坊/盲盒选项卡 + 平铺卡片；
 *   - play：单个活动窗口（客户端与深链使用）。
 * 所有视图切换都在本页面内完成，不打开新窗口。
 */
function renderPage(d: PageData): string {
  const { acts, homeActs, clicks, author, initial, playAct } = d;
  const workshop = acts.filter((a) => a.category !== "blindbox");
  const blindbox = acts.filter((a) => a.category === "blindbox");
  const avatar = faceThumb(author.face, 64) || author.face;
  const actsJson = JSON.stringify(
    acts.map((a) => ({
      key: activityKey(a),
      id: a.id,
      url: a.urlTemplate,
      title: a.title || "活动",
      category: a.category === "blindbox" ? "blindbox" : "workshop",
    })),
  ).replace(/</g, "\\u003c");

  // 首页选项卡：按 admin 列表顺序列出勾选「首页显示」的活动。
  // 多个时是可切换的按钮组；只有一个时也显示模拟器名称（纯文本、不可点击），
  // 但只在窄屏横幅内显示，宽屏仍不显示。
  const homeTabs =
    homeActs.length > 1
      ? `<div class="segbar home-seg" id="homeSeg"><div class="seg">` +
        homeActs
          .map(
            (a, i) =>
              `<button type="button" data-key="${escapeAttr(activityKey(a))}" aria-selected="${
                i === 0 ? "true" : "false"
              }">${escapeHtml(a.title || "活动")}</button>`,
          )
          .join("") +
        `</div></div>`
      : homeActs.length === 1
        ? `<div class="segbar home-seg home-seg-single" id="homeSeg">` +
          `<span class="single">${escapeHtml(homeActs[0].title || "活动")}</span></div>`
        : "";
  const homeStage = homeActs.length
    ? `<div class="home-stage" id="homeStage"><iframe id="homeFrame" data-key="${escapeAttr(
        activityKey(homeActs[0]),
      )}"${initial === "home" ? ` src="${escapeAttr(homeActs[0].urlTemplate)}"` : ""} ` +
      `title="${escapeAttr(homeActs[0].title || "活动模拟器")}" ` +
      `allow="autoplay; fullscreen; gamepad; clipboard-write"></iframe></div>`
    : `<div class="home-empty"><p>最新活动暂时还没有模拟器，请耐心等待...<br>点右上角「所有模拟器」看看历史活动吧～</p>` +
      (acts.length
        ? `<button type="button" class="btn all" id="emptyAllBtn">` +
          `<span class="line">所有</span><span class="line">模拟器</span></button>`
        : "") +
      `</div>`;

  const panel = (cat: "workshop" | "blindbox", list: SimulatorActivityConfig[]) =>
    list.length
      ? `<div class="cards ${cat}">${list.map((a) => cardHtml(a, clicks)).join("")}</div>`
      : `<p class="catalog-empty">该分类下暂时还没有模拟器</p>`;

  // 作者提示文案（横幅与窄屏模态轻提示共用；窄屏模态在第二句前换行）
  const creditBadge =
    `<a class="badge" href="${escapeAttr(AUTHOR_DYNAMIC)}" target="_blank" rel="noopener noreferrer">` +
    `<img src="${escapeAttr(avatar)}" alt="" referrerpolicy="no-referrer" onerror="this.style.display='none'">` +
    `<span>${escapeHtml(author.name)}</span></a>`;
  const creditFirst = `<span>所有模拟器都是</span>${creditBadge}` +
    `<span>制作的，推荐去关注/点赞/打赏🎉 </span>`;
  const creditSecond =
    `<span>此固定网址会及时更新作者的最新模拟器，并且收录了所有历史模拟器</span>`;
  const creditInner = creditFirst + creditSecond;
  // 模态里两行各自独立：用与宽屏 .credit 相同的 flex 行布局，badge 才能与文字视觉居中对齐
  const creditModalInner =
    `<div class="cline">${creditFirst}</div><div class="cline">${creditSecond}</div>`;

  // 目录选项卡：窄屏放横幅第一行（空间有限，保持纯文字现状）；
  // 宽屏放主页面内（横幅下方）：按钮文字后加该类别模拟器数目，按钮组右侧加两类模拟器总点击次数（眼睛图标）
  const catSegInner =
    `<div class="seg">` +
    `<button type="button" data-cat="workshop" aria-selected="true">工坊模拟器</button>` +
    `<button type="button" data-cat="blindbox" aria-selected="false">盲盒模拟器</button>` +
    `</div>`;
  const totalClicks = acts.reduce((n, a) => n + (clicks[activityKey(a)] ?? 0), 0);
  const catSegInnerWide =
    `<div class="seg">` +
    `<button type="button" data-cat="workshop" aria-selected="true">工坊模拟器` +
    `<span class="cat-n">（${workshop.length}）</span></button>` +
    `<button type="button" data-cat="blindbox" aria-selected="false">盲盒模拟器` +
    `<span class="cat-n">（${blindbox.length}）</span></button>` +
    `</div>` +
    `<span class="cat-total" title="所有模拟器总点击次数">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>` +
    `<span class="num">${totalClicks}</span></span>`;
  const catTabs = `<div class="segbar cat-seg">${catSegInner}</div>`;
  const catTabsInline = `<div class="segbar cat-seg">${catSegInnerWide}</div>`;

  const playClass = playAct?.category === "blindbox" ? "blindbox" : "workshop";  const playFrame = playAct
    ? `<iframe id="playFrame" class="frame" src="${escapeAttr(playAct.urlTemplate)}" title="${escapeAttr(
        playAct.title || "活动模拟器",
      )}" allow="autoplay; fullscreen; gamepad; clipboard-write"></iframe>`
    : `<iframe id="playFrame" class="frame" title="活动模拟器" allow="autoplay; fullscreen; gamepad; clipboard-write"></iframe>`;

  return (
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<meta name="referrer" content="no-referrer">` +
    `<link rel="icon" href="/orig_icon.png">` +
    `<title>活动模拟器</title>` +
    `<style>` +
    `*{box-sizing:border-box}` +
    `html{height:100%;color-scheme:light}` +
    // 滚动条：浅灰白底槽 + 灰色滑块（不随系统深色模式变黑）
    `::-webkit-scrollbar{width:10px;height:10px}` +
    `::-webkit-scrollbar-track{background:#f2f2f2}` +
    `::-webkit-scrollbar-thumb{background:#c4c4c4;border-radius:6px}` +
    `::-webkit-scrollbar-thumb:hover{background:#b0b0b0}` +
    `html{scrollbar-color:#c4c4c4 #f2f2f2;scrollbar-width:thin}` +
    `body{min-height:100%;margin:0;background:#f5f3ef;color:#1f1c17;` +
    `font:14px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',sans-serif;` +
    `-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}` +
    // ---------- 顶部横幅：常驻页面顶部（微黄提醒色），活动页在横幅下方，不遮挡内容 ----------
    // sticky：目录（所有模拟器）滚动时横幅钉在视口顶部；首页/活动页本身不滚动，表现不变。
    // z-index 低于提示模态（79/80），卡片等内容从横幅下方穿过。
    `.topbar{flex:0 0 auto;position:sticky;top:0;z-index:50;padding:5px 10px;background:#f5d54a;` +
    `border-bottom:1px solid rgba(150,116,26,.35)}` +
    `.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}` +
    // 灯泡：窄屏时提示文字的入口（首次打开以模态轻提示展示，10 秒后收纳进来）
    `.bulb{display:none;flex:0 0 auto;width:30px;height:30px;padding:0;border:0;border-radius:50%;` +
    `align-items:center;justify-content:center;cursor:pointer;background:rgba(255,193,7,.22);` +
    `color:#8a6d1b;-webkit-tap-highlight-color:transparent;transition:transform .2s ease}` +
    `.bulb svg{width:17px;height:17px}` +
    `.bulb:active{transform:scale(.9)}` +
    `.bulb.blink{animation:bulbBlink .85s ease 2}` +
    `@keyframes bulbBlink{0%,100%{background:rgba(255,193,7,.22);transform:scale(1)}` +
    `50%{background:#ffc107;box-shadow:0 0 0 6px rgba(255,193,7,.3);transform:scale(1.14)}}` +
    // 窄屏提示模态框：居中轻提示，收起时沿弧线缩向灯泡
    `.credit-modal{display:none;position:fixed;left:50%;top:50%;z-index:80;width:min(86vw,340px);` +
    `padding:18px 18px;border-radius:16px;background:#fffdf5;border:1px solid rgba(176,141,44,.28);` +
    `color:#4a3d18;font-size:16.5px;line-height:1.85;text-align:center;--fx:0px;--fy:0px;` +
    `box-shadow:0 18px 46px -16px rgba(0,0,0,.45);transform:translate(-50%,-50%) scale(1);opacity:1;` +
    `transition:transform .35s ease,opacity .3s ease}` +
    `.credit-modal.gone{opacity:0;pointer-events:none;transform:translate(-50%,-50%) scale(.2)}` +
    // 模态内每行与宽屏 .credit 一致：flex 水平居中 + badge 垂直居中
    `.credit-modal .cline{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:2px}` +
    // 收纳动画：单起止单关键帧（位移+缩放+淡出同步），Material 标准缓动，无折返无分段停顿
    `.credit-modal.flying{animation:creditFly .5s cubic-bezier(.4,0,.2,1) forwards}` +
    `@keyframes creditFly{` +
    `0%{transform:translate(-50%,-50%) scale(1);opacity:1}` +
    `100%{transform:translate(calc(-50% + var(--fx)),calc(-50% + var(--fy))) scale(.06);opacity:0}` +
    `}` +
    // 提示时的深色遮罩：压暗页面聚焦提示内容，点页面任意位置关闭
    `.credit-backdrop{display:none;position:fixed;inset:0;z-index:79;background:rgba(0,0,0,.5);` +
    `transition:opacity .5s ease}` +
    `@media(max-width:640px){.credit-modal{display:block}.credit-backdrop{display:block}}` +
    `.credit-backdrop.gone{display:none}` +
    `.credit{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:2px;` +
    `flex:1;min-width:0;margin:0;font-size:15px;line-height:1.75;color:rgba(0,0,0,.62);text-align:center}` +
    // 窄屏横幅会换行：改为分散对齐
    `@media(max-width:1000px){` +
    `.credit{display:block;text-align:justify;text-justify:inter-ideograph}` +
    `}` +
    `.badge{display:inline-flex;align-items:center;gap:4px;margin:0 3px;padding:1px 8px 1px 2px;border-radius:999px;` +
    `background:linear-gradient(135deg,#ffd7e6,#ffe9d6);color:#c2185b;font-weight:600;font-size:12px;` +
    `text-decoration:none;white-space:nowrap;flex:0 0 auto;vertical-align:middle;align-self:center}` +
    `.badge img{width:18px;height:18px;border-radius:50%;object-fit:cover;display:block;background:#fff}` +
    `.badge span{max-width:100px;overflow:hidden;text-overflow:ellipsis}` +
    `.badge:active{opacity:.75}` +
    `.actions{display:flex;align-items:center;gap:6px;flex:0 0 auto}` +
    `.btn{border:0;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:600;` +
    `cursor:pointer;-webkit-tap-highlight-color:transparent;white-space:nowrap;text-decoration:none}` +
    // 去掉粉色投影：叠在黄色横幅上会显出一圈深黄色痕迹
    `.btn.all{display:inline-flex;align-items:center;justify-content:center;background:#111;color:#fff}` +
    `.btn.all .line{display:inline}` +
    `.btn.all:active{opacity:.85}` +
    `.btn.ghost{background:rgba(255,255,255,.85);color:#4a3d18}` +
    `.btn.ghost:active{background:rgba(255,255,255,.65)}` +
    // 网站主页：横幅最左侧入口
    `.btn.site{display:inline-flex;align-items:center;gap:4px;background:rgba(255,255,255,.85);` +
    `color:#4a3d18;flex:0 0 auto}` +
    `.btn.site svg{width:17px;height:17px}` +
    // 窄屏：整条横幅分三列（灯泡 / 中间按钮组居中 / 右侧按钮靠右）
    `@media(max-width:640px){` +
    `.topbar{padding:4px 8px}` +
    `.bar{display:grid;grid-template-columns:auto auto minmax(0,1fr) auto;align-items:center;gap:6px}` +
    `.btn.site{grid-column:1;padding:5px 8px;font-size:11.5px}` +
    // 窄屏省空间：网站主页只留 home 图标
    `.btn.site span{display:none}` +
    `.bulb{display:flex;grid-column:2}` +
    `.credit{display:none}` +
    `body[data-view="home"] .home-seg{display:flex;grid-column:3;justify-self:center}` +
    `body[data-view="all"] .topbar .cat-seg{display:flex;grid-column:3;justify-self:center}` +
    `.actions{grid-column:4;justify-self:end}` +
    `.seg button{padding:7px 10px 4px;font-size:12px}` +
    `.btn{padding:5px 10px;font-size:11.5px}` +
    `}` +
    // 首页/活动页：横幅 + 活动窗口纵向铺满一屏，页面本身不滚动
    `body[data-view="home"],body[data-view="play"]{display:flex;flex-direction:column;height:100dvh;overflow:hidden}` +
    `body[data-view="home"] main,body[data-view="play"] main{flex:1;min-height:0;overflow:hidden}` +
    `main{position:relative}` +
    `[hidden]{display:none!important}` +
    // ---------- 首页：整屏引用单个活动（活动切换按钮在横幅内） ----------
    `.home{height:100%}` +
    `.home-stage{position:relative;height:100%;overflow:hidden;background:#0b0b0d}` +
    `.home-stage iframe{width:calc(100% + var(--sbw,0px));height:100%;border:0;display:block;background:#0b0b0d}` +
    `.topbar .home-seg,.topbar .cat-seg{display:none;min-width:0;padding:0;overflow-x:auto;` +
    `-webkit-overflow-scrolling:touch;white-space:nowrap}` +
    `body[data-view="home"] .home-seg{display:flex;flex:0 0 auto;justify-content:flex-end}` +
    // 单个模拟器的纯文本名称：只在窄屏横幅内显示，宽屏不显示（多选按钮组行为不变）
    `@media(min-width:641px){.topbar .home-seg.home-seg-single{display:none}}` +
    `.home-seg .single{font-size:13px;font-weight:600;color:rgba(0,0,0,.62);white-space:nowrap}` +
    `#viewAll .cat-seg{display:none}` +
    // 宽屏：目录选项卡在主页面内（横幅下方），窄屏时在横幅第一行
    `@media(min-width:641px){#viewAll .cat-seg{display:flex;justify-content:center;padding:8px 12px}}` +
    // 宽屏目录选项卡：按钮文字后跟类别数量；右侧（绝对定位，不挤压居中的按钮组）显示总点击（眼睛图标）
    `#viewAll .cat-seg{position:relative}` +
    `#viewAll .cat-n{margin-left:2px;font-size:12px;font-weight:600;opacity:.7}` +
    `#viewAll .cat-total{position:absolute;right:12px;top:50%;transform:translateY(-50%);` +
    `display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:600;color:rgba(0,0,0,.55)}` +
    `#viewAll .cat-total svg{width:16px;height:16px;opacity:.75}` +
    `#viewAll .cat-total .num{font-variant-numeric:tabular-nums}` +
    `.home-seg .seg,.cat-seg .seg{display:inline-flex;vertical-align:middle}` +
    `.home-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;` +
    `gap:14px;padding:24px;background:#faf8f5;color:rgba(0,0,0,.55);text-align:center}` +
    `.home-empty p{margin:0;font-size:14px;max-width:320px}` +
    // ---------- 目录：选项卡 + 卡片（选项卡与首页同一套样式） ----------
    `.catalog{background:#faf8f5;padding:8px 0 40px}` +
    `.segbar{display:flex;justify-content:center;padding:8px 12px}` +
    `.seg{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:rgba(0,0,0,.06)}` +
    // 横幅内的按钮组：未选中项用浅灰白，避免与黄色横幅底混在一起
    `.topbar .seg{background:rgba(255,255,255,.62)}` +
    // 上下 padding 不对称（8/5）：中文字形在 Arial 度量下视觉重心偏上，下移 1.5px 做光学居中
    `.seg button{display:inline-flex;align-items:center;justify-content:center;border:0;background:transparent;` +
    `border-radius:999px;padding:8px 12px 5px;font-size:13px;font-weight:600;` +
    `line-height:1;color:rgba(0,0,0,.55);cursor:pointer;-webkit-tap-highlight-color:transparent;` +
    `transition:background .18s,color .18s}` +
    `.seg button[aria-selected="true"]{background:#fff;color:#111;box-shadow:0 1px 4px rgba(0,0,0,.1)}` +
    `.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:2px 10px 0}` +
    `@media(min-width:720px){.cards{grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:14px;padding:2px 16px 0}}` +
    `.card{position:relative;display:block;width:100%;padding:0;border:0;border-radius:14px;overflow:hidden;` +
    `aspect-ratio:3/4;text-align:left;cursor:pointer;background:#111 center/cover no-repeat;` +
    `-webkit-tap-highlight-color:transparent;` +
    `transition:transform .22s cubic-bezier(.22,1,.36,1),box-shadow .22s ease}` +
    `.card:hover{transform:translateY(-4px);box-shadow:0 16px 32px -8px rgba(0,0,0,.3)}` +
    `.card:active{transform:translateY(-1px) scale(.99)}` +
    `.card .thumb{position:absolute;inset:0;overflow:hidden;transition:transform .4s cubic-bezier(.22,1,.36,1)}` +
    `.card:hover .thumb{transform:scale(1.05)}` +
    // 缩略图 iframe 按 500px 宽的视窗渲染首屏，再用 JS 按卡片宽度等比缩放
    `.card iframe{position:absolute;left:0;top:0;width:500px;height:1083px;transform-origin:0 0;border:0;` +
    `pointer-events:none;background:transparent}` +
    // 底部遮罩加深，保证名称/次数在任何缩略图上都清晰
    `.card .meta{position:absolute;left:0;right:0;bottom:0;z-index:2;display:flex;align-items:center;gap:6px;` +
    `padding:40px 12px 10px;` +
    `background:linear-gradient(rgba(0,0,0,0) 0%,rgba(0,0,0,.55) 42%,rgba(0,0,0,.92) 100%);color:#fff}` +
    `.card .name{flex:1;min-width:0;font-size:18px;font-weight:600;line-height:1.3;overflow:hidden;` +
    `text-overflow:ellipsis;white-space:nowrap;text-shadow:0 1px 3px rgba(0,0,0,.5)}` +
    `.card .count{flex:0 0 auto;display:inline-flex;align-items:center;gap:4px;font-size:16px;font-weight:600;` +
    `color:rgba(255,255,255,.92);text-shadow:0 1px 3px rgba(0,0,0,.5)}` +
    `.card .count svg{width:19px;height:19px;opacity:.85}` +
    `.catalog-empty{margin:0;padding:60px 20px;text-align:center;color:rgba(0,0,0,.4);font-size:13px}` +
    // ---------- 播放：整屏引用原网页，横幅在上方，滚动交给活动页自身 ----------
    `.play{position:relative;display:flex;justify-content:center;overflow:hidden;background:#0b0b0d;height:100%}` +
    // 引用页（跨域 iframe）的滚动条无法改色：iframe 加宽「实测滚动条宽度」并裁掉右侧，
    // 让原网页自己的滚动条落到可视区之外。移动端是悬浮滚动条（宽度 0），因此不做裁剪，避免切掉内容。
    `.play .frame{flex:0 0 auto;width:calc(100% + var(--sbw,0px));margin-right:calc(0px - var(--sbw,0px));` +
    `height:100%;border:0;display:block;background:#000}` +
    `</style></head><body data-view="${initial}">` +
    // 横幅：常驻页面顶部，活动内容在横幅下方；窄屏只保留灯泡 + 按钮，提示文字以模态轻提示展示
    `<header class="topbar" id="topbar"><div class="bar">` +
    // 网站主页入口（最左侧，带 home 图标）
    `<a class="btn site" href="https://bili-bili.icu" target="_blank" rel="noreferrer">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ` +
    `stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/>` +
    `<path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-5.5h5V20"/></svg>` +
    `<span>网站主页</span></a>` +
    `<button type="button" class="bulb" id="bulb" aria-label="作者提示">` +
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ` +
    `stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/>` +
    `<path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg></button>` +
    `<p class="credit" id="credit">${creditInner}</p>` +
    homeTabs +
    catTabs +
    `<div class="actions">` +
    `<button type="button" class="btn all" id="allBtn"${initial === "all" || !acts.length ? " hidden" : ""}>` +
    `<span class="line">所有</span><span class="line">模拟器</span></button>` +
    `<button type="button" class="btn ghost" id="homeBtn"${initial === "home" ? " hidden" : ""}>模拟器首页</button>` +
    `</div>` +
    `</div></header>` +
    `<main>` +
    // 首页：整屏引用单个活动（活动切换按钮在横幅内）
    `<section class="view home" id="viewHome"${initial === "home" ? "" : " hidden"}>` +
    homeStage +
    `</section>` +
    // 所有模拟器
    `<section class="view catalog" id="viewAll"${initial === "all" ? "" : " hidden"}>` +
    catTabsInline +
    `<div id="panelWorkshop">${panel("workshop", workshop)}</div>` +
    `<div id="panelBlindbox" hidden>${panel("blindbox", blindbox)}</div>` +
    `</section>` +
    // 单个活动
    `<section class="view play ${playClass}" id="viewPlay"${initial === "play" ? "" : " hidden"}>` +
    playFrame +
    `</section>` +
    `</main>` +
    // 窄屏提示模态框（首次打开 10 秒后缩进灯泡）
    `<div class="credit-backdrop gone" id="creditBackdrop"></div>` +
    `<div class="credit-modal gone" id="creditModal">${creditModalInner}</div>` +
    `<script type="application/json" id="actsData">${actsJson}</script>` +
    `<script>` +
    `(function(){` +
    // 实测当前浏览器的经典滚动条宽度（移动端悬浮滚动条为 0），用于 iframe 右侧裁切量
    `(function(){var d=document.createElement('div');` +
    `d.style.cssText='position:absolute;top:-9999px;left:0;width:100px;height:100px;overflow:scroll';` +
    `document.body.appendChild(d);var w=d.offsetWidth-d.clientWidth;d.parentNode.removeChild(d);` +
    `document.documentElement.style.setProperty('--sbw',(w>0?w:0)+'px');})();` +
    `var ACTS=[];try{ACTS=JSON.parse(document.getElementById('actsData').textContent||'[]')}catch(e){}` +
    `var ALL_AVAILABLE=${acts.length ? "true" : "false"};` +
    `var viewHome=document.getElementById('viewHome'),viewAll=document.getElementById('viewAll'),` +
    `viewPlay=document.getElementById('viewPlay'),playFrame=document.getElementById('playFrame'),` +
    `homeBtn=document.getElementById('homeBtn'),allBtn=document.getElementById('allBtn');` +
    // 首页只保留一个活动窗口：切到其他视图时卸载（about:blank）避免后台出声；回到首页再恢复当前选中活动
    `var homeFrame=document.getElementById('homeFrame');` +
    `var homeKey=homeFrame?homeFrame.getAttribute('data-key'):'';` +
    // 换 iframe 网址时用「重建元素」代替改 src：改 src 会给浏览器历史多压一条记录，
    // 导致后退按钮要点两次才生效
    `function loadFrame(frame,url){` +
    `if(!frame||!frame.parentNode)return frame;` +
    `var nf=frame.cloneNode(false);nf.setAttribute('src',url||'about:blank');` +
    `frame.parentNode.replaceChild(nf,frame);return nf;` +
    `}` +
    `function syncHome(detach){` +
    `if(!homeFrame)return;` +
    `if(detach){if(homeFrame.getAttribute('src')!=='about:blank')homeFrame=loadFrame(homeFrame,'about:blank');return;}` +
    `var a=findAct(homeKey);if(a&&homeFrame.getAttribute('src')!==a.url)homeFrame=loadFrame(homeFrame,a.url);` +
    `}` +
    // 首页选项卡（在横幅内）：切换整屏显示的活动
    `var homeBtns=document.querySelectorAll('#homeSeg .seg button');` +
    `for(var hi=0;hi<homeBtns.length;hi++){(function(btn){btn.addEventListener('click',function(){` +
    `homeKey=btn.getAttribute('data-key');` +
    // 首页选项卡切换 = 打开该模拟器，同样计入点击次数
    `reportClick(homeKey);` +
    `for(var k=0;k<homeBtns.length;k++){homeBtns[k].setAttribute('aria-selected',homeBtns[k]===btn?'true':'false');}` +
    `var a=findAct(homeKey);if(a&&homeFrame)homeFrame=loadFrame(homeFrame,a.url);` +
    `});})(homeBtns[hi]);}` +
    `function setView(v){` +
    `viewHome.hidden=v!=='home';viewAll.hidden=v!=='all';viewPlay.hidden=v!=='play';` +
    `homeBtn.hidden=(v==='home');allBtn.hidden=(v==='all'||!ALL_AVAILABLE);` +
    `document.body.setAttribute('data-view',v);` +
    `window.scrollTo(0,0);` +
    `syncHome(v!=='home');` +
    `if(v!=='play'&&playFrame&&playFrame.getAttribute('src'))playFrame=loadFrame(playFrame,'about:blank');` +
    `if(v==='all')fitThumbs();` +
    `}` +
    `function findAct(key){for(var i=0;i<ACTS.length;i++){var a=ACTS[i];` +
    `if(a.key===key||a.id===key||a.url===key)return a;}return null;}` +
    `function openPlay(key,push){` +
    `var a=findAct(key);if(!a)return;` +
    `playFrame=loadFrame(playFrame,a.url);` +
    `viewPlay.className='view play '+(a.category==='blindbox'?'blindbox':'workshop');` +
    `document.title=a.title||'活动模拟器';` +
    `if(push)history.pushState({v:'play',key:key},'','?activity='+encodeURIComponent(a.key));` +
    `setView('play');` +
    `}` +
    `function openAll(push){if(push)history.pushState({v:'all'},'','?view=all');setView('all');}` +
    // 进入首页（点「模拟器首页」按钮或浏览器返回）：展示中的模拟器计入点击次数
    `function openHome(push){if(push)history.pushState({v:'home'},'',location.pathname);setView('home');reportClick(homeKey);}` +
    // 上报一次点击（卡片、首页选项卡、首页入口与刷新首页共用）
    `function reportClick(key){` +
    `if(!key)return;` +
    `try{fetch('/api/simulator-activities/click',{method:'POST',headers:{'Content-Type':'application/json'},` +
    `body:JSON.stringify({id:key}),keepalive:true}).catch(function(){});}catch(e){}` +
    `}` +
    // 卡片点击：先本地 +1 并上报服务端，再在同一页面切到活动
    `function bump(card){` +
    `var el=card.querySelector('.count .num');if(!el)return;` +
    `var n=(parseInt(el.getAttribute('data-n'),10)||0)+1;` +
    `el.setAttribute('data-n',String(n));el.textContent=String(n);` +
    `reportClick(card.getAttribute('data-key'));` +
    `}` +
    `var cards=document.querySelectorAll('.card');` +
    `for(var i=0;i<cards.length;i++){(function(card){card.addEventListener('click',function(){` +
    `bump(card);openPlay(card.getAttribute('data-key'),true);});})(cards[i]);}` +
    // 缩略图：iframe 按 390×844 手机视口渲染，这里按卡片宽度等比缩放，显示首屏
    `function fitThumbs(){` +
    `var cs=document.querySelectorAll('.card');` +
    `for(var i=0;i<cs.length;i++){var f=cs[i].querySelector('iframe');if(!f)continue;` +
    `var w=cs[i].clientWidth;if(!w)continue;f.style.transform='scale('+(w/500)+')';}` +
    `}` +
    `fitThumbs();` +
    `window.addEventListener('resize',fitThumbs);` +
    // 目录选项卡（横幅内与主页面内各一份，窄屏/宽屏分别显示，两份状态同步）
    `var segBtns=document.querySelectorAll('.cat-seg .seg button');` +
    `for(var j=0;j<segBtns.length;j++){(function(btn){btn.addEventListener('click',function(){` +
    `var cat=btn.getAttribute('data-cat');` +
    `for(var k=0;k<segBtns.length;k++){` +
    `segBtns[k].setAttribute('aria-selected',segBtns[k].getAttribute('data-cat')===cat?'true':'false');}` +
    `var pw=document.getElementById('panelWorkshop'),pb=document.getElementById('panelBlindbox');` +
    `if(pw)pw.hidden=(cat!=='workshop');if(pb)pb.hidden=(cat!=='blindbox');` +
    `fitThumbs();` +
    `});})(segBtns[j]);}` +
    // 窄屏提示：首次打开以居中模态显示 10 秒，然后沿弧线缩进横幅最左侧的灯泡并闪烁两次；点灯泡可再次弹出
    `var bulb=document.getElementById('bulb'),creditModal=document.getElementById('creditModal'),` +
    `creditBackdrop=document.getElementById('creditBackdrop'),creditTimer=null,creditHideTimer=null;` +
    `function hideCredit(){` +
    `if(!creditModal)return;` +
    `if(creditTimer){clearTimeout(creditTimer);creditTimer=null;}` +
    // 记录灯泡位置作为飞入终点（--fx/--fy），配合 keyframes 画出上扬的弧线轨迹
    `var m=creditModal.getBoundingClientRect();` +
    `if(bulb&&m.width){var b=bulb.getBoundingClientRect();` +
    `var dx=b.left+b.width/2-(m.left+m.width/2),dy=b.top+b.height/2-(m.top+m.height/2);` +
    `creditModal.style.setProperty('--fx',dx+'px');creditModal.style.setProperty('--fy',dy+'px');}` +
    `creditModal.classList.add('flying');` +
    // 遮罩随动画淡出，不立刻消失，避免突兀
    `if(creditBackdrop){creditBackdrop.style.opacity='0';creditBackdrop.style.pointerEvents='none';}` +
    `if(creditHideTimer)clearTimeout(creditHideTimer);` +
    `creditHideTimer=setTimeout(function(){creditModal.classList.add('gone');creditModal.classList.remove('flying');` +
    `creditModal.style.removeProperty('--fx');creditModal.style.removeProperty('--fy');` +
    `if(creditBackdrop){creditBackdrop.classList.add('gone');creditBackdrop.style.opacity='';` +
    `creditBackdrop.style.pointerEvents='';}},560);` +
    // 灯泡在提示飞到位后再闪烁，读起来像「收纳进去」
    `if(bulb){setTimeout(function(){bulb.classList.remove('blink');void bulb.offsetWidth;` +
    `bulb.classList.add('blink');},440);}` +
    `}` +
    `function showCredit(){` +
    `if(!creditModal)return;` +
    // 飞行途中再次打开：取消尚未完成的收尾，避免提示被定时器误隐藏
    `if(creditHideTimer){clearTimeout(creditHideTimer);creditHideTimer=null;}` +
    `creditModal.classList.remove('gone');creditModal.classList.remove('flying');` +
    `creditModal.style.removeProperty('--fx');creditModal.style.removeProperty('--fy');` +
    `if(creditBackdrop){creditBackdrop.classList.remove('gone');creditBackdrop.style.opacity='';` +
    `creditBackdrop.style.pointerEvents='';}` +
    `if(creditTimer)clearTimeout(creditTimer);` +
    `creditTimer=setTimeout(hideCredit,10000);` +
    `}` +
    `if(bulb)bulb.addEventListener('click',function(){showCredit();});` +
    `if(creditBackdrop)creditBackdrop.addEventListener('click',function(){hideCredit();});` +
    // 顶部按钮
    `if(allBtn)allBtn.addEventListener('click',function(){openAll(true);});` +
    `if(homeBtn)homeBtn.addEventListener('click',function(){openHome(true);});` +
    `var emptyAllBtn=document.getElementById('emptyAllBtn');` +
    `if(emptyAllBtn)emptyAllBtn.addEventListener('click',function(){openAll(true);});` +
    // 浏览器前进/后退
    `window.addEventListener('popstate',function(){` +
    `var p=new URLSearchParams(location.search),act=p.get('activity');` +
    `if(act){openPlay(act,false);return;}` +
    `if(p.get('view')==='all'){openAll(false);return;}` +
    `openHome(false);` +
    `});` +
    `var init=document.body.getAttribute('data-view')||'home';` +
    `if(init!=='home')syncHome(true);` +
    // 刷新/首次打开首页：当前展示的模拟器计入一次点击
    `if(init==='home')reportClick(homeKey);` +
    // 窄屏首次进入：提示只在每台设备上出现一次（localStorage 记忆）
    `var creditSeen=false;try{creditSeen=localStorage.getItem('moniqi-credit-seen')==='1';}catch(e){}` +
    `if(!creditSeen&&window.matchMedia&&window.matchMedia('(max-width:640px)').matches){` +
    `try{localStorage.setItem('moniqi-credit-seen','1');}catch(e){}` +
    `setTimeout(showCredit,300);}` +
    `})();` +
    `</script>` +
    `</body></html>`
  );
}

/**
 * /moniqi —— 模拟器聚合页（公开、无密码）。
 *
 * - 无参数：首页，顶部选项卡切换 admin 勾选「首页显示」的单个活动；
 * - ?view=all：所有模拟器目录（工坊 / 盲盒）；
 * - ?activity=<id|url>：直接打开某个活动（客户端活动入口与深链使用）。
 * 页面内不弹任何提示框，所有视图切换都在本页面内完成。
 */
export async function GET(request: Request) {
  const config = await readAdminConfig();
  const acts = (config?.simulator_activities || []).filter(
    (a) => a && a.enabled !== false && typeof a.urlTemplate === "string" && a.urlTemplate.trim(),
  );

  const url = new URL(request.url);
  const activityParam = (url.searchParams.get("activity") || "").trim();
  const roomId = (url.searchParams.get("room_id") || "").trim();
  const uid = (url.searchParams.get("uid") || "").trim();
  const matched = activityParam
    ? acts.find((a) => a.id === activityParam || a.urlTemplate === activityParam)
    : undefined;
  // 客户端透传直播间/用户参数时，替换网址占位符后再加载
  const playAct = matched
    ? { ...matched, urlTemplate: fillUrlParams(matched.urlTemplate, roomId, uid) }
    : undefined;

  const initial: "home" | "all" | "play" = playAct
    ? "play"
    : url.searchParams.get("view") === "all"
      ? "all"
      : "home";

  const [clicks, author] = await Promise.all([readSimulatorClicks(), readAuthor()]);

  // 目录里再次打开该活动时也用填好占位符的网址
  const actsForLinks = playAct ? acts.map((a) => (a === matched ? playAct : a)) : acts;

  const html = renderPage({
    acts: actsForLinks,
    homeActs: acts.filter((a) => a.homeVisible === true),
    clicks,
    author,
    initial,
    playAct,
  });

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
