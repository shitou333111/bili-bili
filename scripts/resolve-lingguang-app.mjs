#!/usr/bin/env node
// 灵光分享链接 → 内层闪应用真实地址（packageUrl）解析脚本
//
// 用法：
//   node scripts/resolve-lingguang-app.mjs <灵光分享链接>
//   node scripts/resolve-lingguang-app.mjs https://www.lingguang.com/share/FLASH_APP-xxxx
//
// 原理：
//   分享页（www.lingguang.com）只是外壳，真正的内容是一个静态包，地址由分享详情接口
//   POST https://cognihome.lingguang.com/share/queryShareInfo.json 返回
//   （result.content.packageUrl）。该接口带 ctoken 校验，无法直接用 curl 重放；
//   这里用无头 Chrome 打开分享页，从页面自身发出的请求里读取该响应，
//   因此无需登录、无需手工复制 token。
//
// 依赖：本机已安装 Chrome（或 Edge），Node >= 22（内置 WebSocket 与 fetch）。
// 环境变量：
//   CHROME_PATH   指定浏览器可执行文件路径
//   LLG_HEADFUL=1 改用有头浏览器（窗口移到屏幕外），页面加载不出来时可尝试
//
// 页面加载失败时会自动重新导航一次；仍失败则输出诊断信息（当前地址、已发出的请求等）。

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TIMEOUT_MS = 180000;

// 注入到分享页的 hook：记录页面自身发出的 XHR/fetch 响应文本（分享详情接口带 ctoken）
const CAPTURE_HOOK = `(function () {
  window.__llgCap = [];
  window.__llgReq = [];
  function req(u) { try { window.__llgReq.push(String(u).slice(0, 300)); } catch (e) {} }
  function push(url, text) {
    if (!text || text.length < 200) return;
    window.__llgCap.push({ u: String(url), t: text.slice(0, 2000000) });
  }
  var of = window.fetch;
  if (of) {
    window.fetch = function (a) {
      try { req(a && a.url ? a.url : a); } catch (e) {}
      var p = of.apply(this, arguments);
      try {
        p.then(function (res) {
          try { res.clone().text().then(function (t) { push(res.url, t); }).catch(function () {}); } catch (e) {}
        }).catch(function () {});
      } catch (e) {}
      return p;
    };
  }
  var X = XMLHttpRequest.prototype, oo = X.open, os = X.send;
  X.open = function (m, u) { this.__u = u; try { req(u); } catch (e) {} return oo.apply(this, arguments); };
  X.send = function () {
    var self = this;
    self.addEventListener("load", function () { try { push(self.__u, self.responseText); } catch (e) {} });
    return os.apply(this, arguments);
  };
})();`;

const input = process.argv[2];
if (!input) {
  console.error("用法: node scripts/resolve-lingguang-app.mjs <灵光分享链接>");
  process.exit(1);
}

// 已经是内层静态包地址，直接输出
if (/render\.lingguangcontent\.com\/.+\/index\.html/.test(input)) {
  console.log(input);
  process.exit(0);
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);

const chromePath = CHROME_CANDIDATES.find((p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
});
if (!chromePath) {
  console.error("未找到 Chrome/Edge，请设置环境变量 CHROME_PATH 指向浏览器可执行文件");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PKG_RE = /^https?:\/\/render\.lingguangcontent\.com\/.+\/index\.html$/;

function findPackageUrl(value, depth = 0) {
  if (depth > 8) return null;
  if (typeof value === "string") {
    if (PKG_RE.test(value)) return value;
    // 分享详情接口会把应用信息再编码成一段 JSON 字符串（result.content 字段）
    if (value.length > 20 && value.includes("packageUrl")) {
      try {
        const nested = findPackageUrl(JSON.parse(value), depth + 1);
        if (nested) return nested;
      } catch {}
    }
    return null;
  }
  if (!value || typeof value !== "object") return null;
  for (const v of Object.values(value)) {
    const nested = findPackageUrl(v, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function findTitle(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) return null;
  if (typeof value.appName === "string" && value.appName) return value.appName;
  if (typeof value.title === "string" && value.title) return value.title;
  for (const v of Object.values(value)) {
    const t = findTitle(v, depth + 1);
    if (t) return t;
  }
  return null;
}

const port = 9400 + Math.floor(Math.random() * 200);
// 固定 profile 目录：复用浏览器缓存，第二次起页面加载明显更快（分享页静态资源较多）
const profileDir = path.join(os.tmpdir(), "llg-resolve-profile");
fs.mkdirSync(profileDir, { recursive: true });
const chromeArgs = [
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-dev-shm-usage",
  "--hide-scrollbars",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  // 使用普通 UA：灵光页面会跑 bigfish 风控脚本，HeadlessChrome 标识可能被拦截导致页面不发起分享详情请求
  "--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profileDir}`,
  "--window-size=430,932",
  "about:blank",
];
// 默认无头；LLG_HEADFUL=1 时用有头浏览器（窗口移到屏幕外），页面加载更稳定
if (process.env.LLG_HEADFUL === "1") {
  chromeArgs.unshift("--window-position=-32000,-32000");
} else {
  chromeArgs.unshift("--headless=new");
}
const chrome = spawn(chromePath, chromeArgs, { stdio: "ignore" });
console.log("正在打开灵光分享页解析，请稍候（首次约 30~90 秒）...");

let finished = false;
function finish(code, message) {
  if (finished) return;
  finished = true;
  if (message) (code === 0 ? console.log : console.error)(message);
  try {
    chrome.kill();
  } catch {}
  setTimeout(() => process.exit(code), 300);
}

(async () => {
  let targets = null;
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      targets = await res.json();
      if (targets.some((t) => t.type === "page")) break;
    } catch {}
    await sleep(250);
  }
  const pageTarget = (targets || []).find((t) => t.type === "page");
  if (!pageTarget) return finish(1, "无法连接无头浏览器（Chrome 启动失败）");

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("DevTools WebSocket 连接失败"));
  });

  let msgId = 0;
  const pending = new Map();
  const send = (method, params = {}) => {
    const id = ++msgId;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };

  const netReqs = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Network.requestWillBeSent") {
      netReqs.push(String(msg.params.request.url).slice(0, 160));
      return;
    }
    if (msg.method === "Network.loadingFailed") {
      netReqs.push(`FAILED ${msg.params.errorText} ${Math.round(msg.params.timestamp || 0)}`);
      return;
    }
    if (!msg.id || !pending.has(msg.id)) return;
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable").catch(() => {});
  // 在页面脚本执行前注入 hook：记录页面自身发出的 XHR/fetch 响应文本。
  // 分享详情接口带 ctoken 校验，只能从页面内部取，不能直接在 Node 里重放。
  await send("Page.addScriptToEvaluateOnNewDocument", { source: CAPTURE_HOOK });

  // 轮询页面内 hook 记录，命中含 packageUrl 的响应即返回其文本
  async function pollCapture(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !finished) {
      await sleep(1500);
      const result = await send("Runtime.evaluate", {
        expression:
          "(function(){var l=window.__llgCap||[];for(var i=0;i<l.length;i++){if((l[i].t||'').indexOf('packageUrl')>=0)return l[i].t;}return '';})()",
        returnByValue: true,
      }).catch(() => null);
      const v = result && result.result && typeof result.result.value === "string" ? result.result.value : "";
      if (v) return v;
    }
    return "";
  }

  let text = "";
  for (let attempt = 1; attempt <= 2 && !text && !finished; attempt++) {
    await send("Page.navigate", { url: input });
    text = await pollCapture(Math.round(TIMEOUT_MS / 2));
  }

  if (!text) {
    // 诊断信息：确认页面是否真的加载、hook 是否生效
    const diag = await send("Runtime.evaluate", {
      expression:
        "JSON.stringify({href:location.href,rs:document.readyState,cap:(window.__llgCap||[]).length,reqs:(window.__llgReq||[]).slice(0,20),res:performance.getEntriesByType('resource').map(function(e){return e.name.slice(0,140)+' | '+Math.round(e.duration)+(e.transferSize===0?' | 0B':'')}).slice(0,30)})",
      returnByValue: true,
    }).catch(() => null);
    const detail = diag && diag.result && diag.result.value ? diag.result.value : "";
    return finish(1, `超时：未能捕获分享详情接口响应，请确认链接可正常打开\n${detail}\nnet: ${JSON.stringify(netReqs.slice(-30))}`);
  }

  {
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    let pkg = json ? findPackageUrl(json) : null;
    if (!pkg) {
      // 兜底：直接从文本里抠 URL（兼容被转义的 JSON 字符串）
      const m = text.match(
        /https?:(?:\\\/|\\u002F|\/){2}render\.lingguangcontent\.com(?:\\\/|\\u002F|\/)[^"'\s\\]+?index\.html/,
      );
      if (m) pkg = m[0].replace(/\\u002F/g, "/").replace(/\\\//g, "/");
    }
    if (!pkg) return finish(1, `已拿到分享详情，但未找到 packageUrl：\n${text.slice(0, 800)}`);
    const title = (json && findTitle(json)) || "";
    return finish(0, `${title ? `应用名称: ${title}\n` : ""}内层地址: ${pkg}`);
  }
})().catch((e) => finish(1, `执行失败: ${e.message}`));
