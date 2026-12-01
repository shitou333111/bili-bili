import { NextResponse } from "next/server";
import { readAdminConfig } from "@/lib/admin-config";

export const dynamic = "force-dynamic";

/** 外部模拟器致谢/免责文案（与 App 内模拟器保持一致） */
const NOTICE_TEXT =
  "这个模拟器是直接引用的他人的👍。感谢/赞善，请根据本页面的原作者信息。如果原作者觉得不妥，可以联系我删除。";

/** HTML 转义（用于标题、URL 等插入 HTML 的文本） */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 无启用活动时的提示页 */
function emptyPage(): string {
  return (
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<link rel="icon" href="/orig_icon.png">` +
    `<title>活动模拟</title>` +
    `<style>` +
    `*{box-sizing:border-box}` +
    `html,body{height:100%;margin:0}` +
    `body{display:flex;align-items:center;justify-content:center;padding:24px;background:#1b1533;color:#fff;` +
    `font:15px/1.85 -apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',sans-serif;` +
    `-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;` +
    `background-image:radial-gradient(120% 80% at 50% 0%,#3a2f7a 0%,rgba(27,21,51,0) 60%),` +
    `radial-gradient(95% 70% at 50% 100%,#2a2456 0%,rgba(27,21,51,0) 55%)}` +
    `.wrap{display:flex;flex-direction:column;align-items:center;gap:20px;width:100%;max-width:440px}` +
    `.card{width:100%;padding:36px 30px 32px;border-radius:22px;text-align:center;` +
    `background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);` +
    `box-shadow:0 24px 60px rgba(0,0,0,.45);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);` +
    `animation:rise .5s cubic-bezier(.22,1,.36,1) both}` +
    `@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}` +
    `.mark{width:56px;height:56px;margin:0 auto 20px;border-radius:50%;display:flex;align-items:center;` +
    `justify-content:center;background:linear-gradient(135deg,#8a5cff,#5b8cff);` +
    `box-shadow:0 10px 26px rgba(122,92,255,.45)}` +
    `.mark svg{width:26px;height:26px}` +
    `p{margin:0;font-size:15.5px;font-weight:600;letter-spacing:.2px;text-align:center}` +
    `.home{display:inline-flex;align-items:center;gap:10px;padding:12px 24px;border-radius:999px;` +
    `background:#221d24;color:#fff;font-size:13px;font-weight:600;text-decoration:none;` +
    `box-shadow:0 14px 30px -14px rgba(34,29,36,.75);transition:transform .18s ease,background .18s ease,box-shadow .18s ease}` +
    `.home:hover{background:#2f2831;transform:translateY(-2px)}` +
    `.home:active{transform:scale(.95)}` +
    `.home .ic{display:flex;align-items:center;justify-content:center;width:24px;height:24px;flex:0 0 auto;` +
    `border-radius:50%;background:rgba(255,255,255,.1);color:#9df0cf}` +
    `.home .ic svg{width:14px;height:14px}` +
    `.home .domain{font-size:12px;font-weight:500;color:rgba(255,255,255,.6)}` +
    `.home .arrow{font-size:14px;color:rgba(255,255,255,.7)}` +
    `</style></head><body>` +
    `<div class="wrap">` +
    `<div class="card">` +
    `<div class="mark"><svg viewBox="0 0 24 24" fill="#fff"><path d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9z"/></svg></div>` +
    `<p>当前活动暂时还没有模拟，请耐心等待···</p>` +
    `</div>` +
    `<a class="home" href="https://bili-bili.icu" target="_blank" rel="noreferrer">` +
    `<span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M3.5 10.5 12 3.5l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-5.5h5V20"/></svg></span>` +
    `返回网站首页` +
    `<span class="domain">bili-bili.icu</span>` +
    `<span class="arrow">→</span>` +
    `</a>` +
    `</div></body></html>`
  );
}

/** 活动页：直接全屏加载外部模拟器 iframe，并弹出致谢/免责提示框 */
function activityPage(url: string, title: string): string {
  const safeUrl = escapeHtml(url);
  const safeTitle = escapeHtml(title || "活动模拟");
  return (
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<meta name="referrer" content="no-referrer">` +
    `<link rel="icon" href="/orig_icon.png">` +
    `<title>${safeTitle}</title>` +
    `<style>` +
    `html,body{margin:0;height:100%;background:#000;overflow:hidden}` +
    `iframe{position:fixed;inset:0;width:100%;height:100%;border:0;background:#000}` +
    `.mask{position:fixed;inset:0;z-index:10;display:flex;align-items:center;justify-content:center;` +
    `padding:24px;background:rgba(0,0,0,.6);-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px)}` +
    `.card{width:100%;max-width:384px;max-height:100%;overflow:auto;box-sizing:border-box;padding:20px;` +
    `border:1px solid rgba(255,255,255,.1);border-radius:16px;background:#1c1c1e;color:#fff;text-align:center;` +
    `font:14px/1.7 -apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',sans-serif;` +
    `box-shadow:0 20px 50px rgba(0,0,0,.5)}` +
    `.url{margin-top:8px;font-size:12px;color:rgba(255,255,255,.6);word-break:break-all}` +
    `.url a{color:#7cc4ff;text-decoration:underline}` +
    `button{margin-top:20px;width:100%;height:40px;border:0;border-radius:999px;background:#FB7299;` +
    `color:#fff;font-size:15px;font-weight:500;cursor:pointer;-webkit-tap-highlight-color:transparent}` +
    `button:active{opacity:.8}` +
    `</style></head><body>` +
    `<iframe src="${safeUrl}" title="${safeTitle}" allow="autoplay; fullscreen; gamepad; clipboard-write"></iframe>` +
    `<div class="mask" id="notice">` +
    `<div class="card">` +
    `<div>${NOTICE_TEXT}</div>` +
    `<div class="url">原网址 <a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a></div>` +
    `<button type="button" id="noticeOk">确认</button>` +
    `</div></div>` +
    `<script>document.getElementById("noticeOk").addEventListener("click",function(){` +
    `document.getElementById("notice").style.display="none";});</script>` +
    `</body></html>`
  );
}

/**
 * /moniqi —— 活动模拟外部页（公开、无密码、无入口路由）。
 *
 * 只渲染 admin 配置里第一条启用的模拟器活动：直接以 iframe 加载其外部网址，
 * 与 App 内保持一致；打开时弹出致谢/免责提示框（点“确认”关闭）。
 * 无启用活动时显示等待提示。
 */
export async function GET() {
  const config = await readAdminConfig();
  const acts = (config?.simulator_activities || []).filter(
    (a) => a && a.enabled !== false && typeof a.urlTemplate === "string" && a.urlTemplate.trim()
  );
  const act = acts[0];

  if (!act) {
    return new NextResponse(emptyPage(), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return new NextResponse(activityPage(act.urlTemplate, act.title), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}
