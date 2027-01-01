use serde_json::Value;
use tauri::{Emitter, Manager, WebviewUrl};
// 桌面端用 WebviewBuilder 建子 WebView；移动端不支持子 WebView，用 WebviewWindowBuilder 建独立窗口
#[cfg(desktop)]
use tauri::WebviewBuilder;
#[cfg(not(desktop))]
use tauri::WebviewWindowBuilder;

/// 真实活动面板子 WebView label（桌面端 + 移动端统一使用）
const REAL_ACTIVITY_PANEL_LABEL: &str = "real-activity-panel";

/// 全局复用单个 reqwest Client（连接池/TLS 会话跨请求复用，避免每请求重建握手）。
/// 各命令的超时通过 tokio::time::timeout 单独控制，不影响连接池复用。
/// 并发安全：reqwest::Client 是 Arc<inner>，可被多个命令并发使用。
/// pub(crate)：展示本地服务器（server.rs）的 dev 反向代理也复用该连接池。
pub(crate) fn shared_client() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36")
                .build()
                .expect("构建全局 HTTP 客户端失败")
        })
        .clone()
}

/// 为 Future 包裹超时，返回 Err(String)（reqwest Client 本身无 per-request timeout，
/// 需在各命令层按业务需要设置超时）
async fn with_timeout<T, F>(secs: u64, fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>>,
{
    match tokio::time::timeout(std::time::Duration::from_secs(secs), fut).await {
        Ok(inner) => inner,
        Err(_) => Err(format!("请求超时（{}s）", secs)),
    }
}

#[tauri::command]
async fn fetch_json(url: String) -> Result<Value, String> {
    // 复用全局 client（连接池/TLS 复用）；B站 API 请求需 Referer，单独设置
    let resp = with_timeout(30, async {
        shared_client()
            .get(&url)
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36")
            .header("Referer", "https://live.bilibili.com/")
            .send()
            .await
            .map_err(|e| format!("请求失败: {}", e))
    })
    .await?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取响应体失败: {}", e))?;

    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), &body[..body.len().min(200)]));
    }

    serde_json::from_str(&body).map_err(|e| format!("JSON解析失败: {} body: {}", e, &body[..body.len().min(200)]))
}

#[tauri::command]
fn debug_acl(webview: tauri::Webview) -> String {
    let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
    let label = webview.label().to_string();
    let window_label = webview.window().label().to_string();
    serde_json::json!({
        "webview_url": url,
        "webview_label": label,
        "window_label": window_label,
        "hint": "检查 webview_url 是否匹配 capabilities/default.json 中 remote.urls 的 URLPattern"
    })
    .to_string()
}

/// 读取页面最大宽度（单一源头：src/lib/page-config.json，TypeScript 也读同一文件）。
#[cfg(desktop)]
fn page_max_width() -> f64 {
    let raw = include_str!("../../src/lib/page-config.json");
    let v: serde_json::Value = serde_json::from_str(raw)
        .unwrap_or(serde_json::json!({"page_max_width": 1000}));
    v["page_max_width"].as_f64().unwrap_or(1000.0)
}

/// 读取桌面端自定义窗口标题栏高度（单一源头：src/lib/page-config.json，TypeScript 也读同一文件）。
/// 主窗口 decorations:false，标题栏由 WindowTitleBar 渲染在顶部；真实活动页子 WebView 需
/// 下移该高度，避免盖住软件窗口标题栏。
#[cfg(desktop)]
fn desktop_titlebar_h() -> f64 {
    let raw = include_str!("../../src/lib/page-config.json");
    let v: serde_json::Value = serde_json::from_str(raw)
        .unwrap_or(serde_json::json!({"desktop_titlebar_h": 36}));
    v["desktop_titlebar_h"].as_f64().unwrap_or(36.0)
}

/// Android：通过 JNI 调用面板 Activity 的 finish()，真正结束它并从返回栈移除。
///
/// 这是 Tauri 官方 Android 多窗口机制（https://v2.tauri.app/learn/mobile-multiwindow/）
/// 要求的关闭方式：每个面板通过 `WebviewWindowBuilder::activity_name()` 指定独立 Activity，
/// 打开时 `startActivity` 把它压到模拟器（MainActivity）的返回栈上方。
///
/// 关闭链路（源码确认）：
///   finish() → onActivityDestroy（tao/ndk_glue.rs）→ 触发 WindowEvent::Destroyed
///   → Tauri 移除该窗口并释放 label → 下次打开可正常重建（解决"第二次打不开"）。
///
/// 系统返回键：WryActivity 原生判定 webview canGoBack() 则 goBack()，否则
/// onBackPressed() → finish()。因此标题栏脚本向历史压入一个哨兵记录，使返回键命中
/// canGoBack()=true → goBack() → 触发 popstate → 走 JS dismiss() → IPC close_*_panel
/// （先播收起动画再 finish，并 emit 关闭事件让前端复位面板状态）。
///
/// 相比旧的 setContentView 顶替方案：模拟器 Activity 始终在栈底不被顶替，
/// 因此不再有黑屏、上滑拽回、label 永久泄漏等问题。
#[cfg(target_os = "android")]
fn android_finish_activity(app: &tauri::AppHandle, webview_label: &str) {
    let Some(wv) = app.get_webview(webview_label) else {
        eprintln!("[BILI-ANDROID] android_finish_activity: 找不到 webview label={webview_label}");
        return;
    };
    // jni_handle() 定义在 PlatformWebview 上，Webview 需经 with_webview（主线程回调）取得。
    // 注意：① JniHandle::exec 是异步的（把闭包发送到 WebView 线程），返回 () 而非 Result，
    // 所以只检查 with_webview 的派发结果，JNI 调用结果在闭包内通过 call_method 的 Result 记录；
    // ② with_webview 与 exec 的闭包都要求 'static + Send，因此捕获改为 owned String。
    let label = webview_label.to_string();
    if let Err(e) = wv.with_webview(move |platform_wv| {
        platform_wv.jni_handle().exec(move |env, activity, _webview| {
            if activity.is_null() {
                eprintln!("[BILI-ANDROID] android_finish_activity: activity 为空 label={label}");
                return;
            }
            // finish() 结束 Activity 后立即 overridePendingTransition(0,0) 关闭默认的
            // Activity 退出转场动画：否则 JS 收起动画播完后系统还会再播一次
            // "黑背景页面向右收起"的转场，看起来像收起了两次。
            use jni::objects::JValue;
            let res = env.call_method(activity, "finish", "()V", &[]);
            match res {
                Ok(_) => eprintln!("[BILI-ANDROID] finish Activity ({label}) 成功"),
                Err(e) => eprintln!("[BILI-ANDROID] finish Activity ({label}) 失败: {e}"),
            }
            let _ = env.call_method(
                activity,
                "overridePendingTransition",
                "(II)V",
                &[JValue::Int(0), JValue::Int(0)],
            );
        });
    }) {
        eprintln!("[BILI-ANDROID] android_finish_activity: with_webview 派发失败 label={webview_label}: {e}");
    }
}

/// 移动端（iOS）：隐藏面板（复用策略，不销毁窗口）。
///
/// iOS 的 tao 关闭窗口不会触发 WindowEvent::Destroyed（仅应用退出时触发），Tauri 注册表中的
/// label 永远无法释放 → 再次创建必然 WebviewLabelAlreadyExists。因此 iOS 面板"创建一次 + 复用"，
/// 关闭仅隐藏（set_visible(false)），打开时导航/显示。隐藏后把主窗口重新置为 key，
/// 确保模拟器页面回到前台显示。
#[cfg(target_os = "ios")]
fn hide_mobile_panel(app: &tauri::AppHandle, label: &str) {
    if let Some(panel) = app.get_webview_window(label) {
        let _ = panel.hide();
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_focus();
    }
}

/// 真实活动页标题栏注入脚本：带左侧返回按钮，点击返回通过 Tauri IPC 调用
/// close_real_activity_panel 命令关闭面板。
/// 与模拟器活动（页面内 iframe，无原生窗口）完全独立，不复用任何代码。
///
/// `top_offset`：标题栏额外顶部偏移（桌面/移动端均为 0）。
///  - 桌面端 = 0：子 WebView 已由 Rust 下移到自定义窗口标题栏下方，标题栏贴面板顶（安全区=0）。
///  - 移动端 = 0：黑抽页铺满整个全屏窗口，顶部安全区由脚本自行检测（避免 React 的
///    --safe-top CSS 变量跨文档无效的问题，详见下方可靠性说明）。
///
/// 移动端可靠性说明（为什么不能只靠 env() 探测）：
///  - 黑抽页是独立 H5 文档，React 的 --safe-top 变量无法作用到这里（CSS 变量跨文档无效）。
///  - env(safe-area-inset-top) 只有在页面 viewport-fit=cover 时才有值；且 Android 系统
///    WebView 不支持 env()（Android 15 起强制 edge-to-edge，状态栏会盖住 WebView 顶部）。
///  - 若探测失败时标题栏仍顶到 y=0，就会被状态栏遮住，看起来像"没有标题栏"。
///  - 因此脚本：①尽力注入 viewport-fit=cover；②body 就绪后探测 env()；③取不到时用平台
///    兜底值（iOS 47 / Android 24），保证标题栏始终位于状态栏之下。
fn real_activity_title_bar_script(title: &str, top_offset: f64) -> String {
    let escaped = title
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace('\n', "\\n")
        .replace('\r', "");
    format!(
        r##"(function () {{
  if (window.__BILI_REAL_ACTIVITY_TITLEBAR__) return;
  window.__BILI_REAL_ACTIVITY_TITLEBAR__ = true;
  var TITLE = '{escaped}';
  var TOP_OFFSET = {top_offset};
  var BAR_H = 44;
  var __totalH = 0;
  // 尽力确保 viewport-fit=cover：env(safe-area-inset-top) 只有在该模式下才有值。
  // 页面 head 可能尚未解析完成，挂载循环中会反复调用直到成功。
  function ensureViewportFit() {{
    try {{
      var m = document.querySelector('meta[name="viewport"]');
      if (m) {{
        var c = m.getAttribute('content') || '';
        if (c.indexOf('viewport-fit') === -1) {{
          m.setAttribute('content', c + ', viewport-fit=cover');
        }}
      }} else if (document.head) {{
        var meta = document.createElement('meta');
        meta.name = 'viewport';
        meta.content = 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover';
        document.head.appendChild(meta);
      }}
    }} catch (e) {{}}
  }}
  // 读取顶部安全区高度（三选一）：页面 --safe-top → env() 探针 → 平台兜底。
  function readSafeTop() {{
    try {{
      var v = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
      if (v > 0) return v;
    }} catch (e) {{}}
    try {{
      // env() 只能写进 CSS 字符串，绝不能写成 JS 表达式（0px 是非法标识符，会整段语法报错）。
      var pr = document.createElement('div');
      pr.style.cssText =
        'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top, 0px);visibility:hidden;pointer-events:none;';
      document.documentElement.appendChild(pr);
      var h = parseInt(getComputedStyle(pr).height) || 0;
      pr.remove();
      if (h > 0) return h;
    }} catch (e) {{}}
    try {{
      var ua = navigator.userAgent || '';
      if (/iPad|iPhone|iPod/.test(ua)) return 47; // iOS 刘海/状态栏
      // Android：默认非 edge-to-edge（Tauri 未启用），WebView 内容本身从系统状态栏下方开始，
      // 状态栏是独立的黑条，标题栏无需再加安全区高度；否则标题栏会被额外垫高，
      // 视觉上形成"状态栏黑条 + 标题栏"两个黑条相接（标题栏高度像 2 倍）。
      // 若设备为 Android 15+ 强制 edge-to-edge，env() 探针已能取到真实 inset，不会走到这里。
      if (/Android/.test(ua)) return 0;
    }} catch (e) {{}}
    return 0;
  }}
  function mount() {{
    try {{
      if (!document.body) return false;
      ensureViewportFit();
      // body 就绪后再检测安全区：此时 viewport-fit 已注入，env() 可取到真实值；
      // 若仍取不到（如 Android WebView 不支持 env）则回退到平台兜底值。
      var SAFE_TOP = readSafeTop();
      var BAR_TOTAL_H = SAFE_TOP + BAR_H;
      var BAR_TOP = TOP_OFFSET;
      var TOTAL_H = BAR_TOTAL_H + TOP_OFFSET;
      __totalH = TOTAL_H;
      var oldBar = document.getElementById("__bili_real_titlebar__");
      if (oldBar) oldBar.remove();
      var oldMask = document.getElementById("__bili_real_titlebar_mask__");
      if (oldMask) oldMask.remove();
      // 1. 标题栏圆角缝隙遮罩：黑色，仅盖住标题栏整行（含安全区），不向上铺黑。
      var mask = document.createElement("div");
      mask.id = "__bili_real_titlebar_mask__";
      mask.style.cssText =
        "position:fixed;top:" + BAR_TOP + "px;left:0;right:0;height:" + BAR_TOTAL_H + "px;z-index:2147483645;" +
        "background:#000;pointer-events:none;";
      // 2. 标题栏本体（黑色、顶部两角圆角、居中显示标题、固定不随页面滚动）。
      //    padding-top = SAFE_TOP：黑色覆盖状态栏/刘海区域，标题文字落在其下方 44px 行。
      var bar = document.createElement("div");
      bar.id = "__bili_real_titlebar__";
      bar.style.cssText =
        "position:fixed;top:" + BAR_TOP + "px;left:0;right:0;height:" + BAR_TOTAL_H + "px;padding-top:" + SAFE_TOP + "px;z-index:2147483646;" +
        "background:#000;color:#fff;font-size:16px;font-weight:500;line-height:" + BAR_H + "px;" +
        "text-align:center;font-family:'PingFang SC','Microsoft YaHei',sans-serif;" +
        "border-radius:12px 12px 0 0;user-select:none;-webkit-user-select:none;" +
        "display:flex;align-items:center;justify-content:center;box-sizing:border-box;";
      // 3. 返回按钮（与标题文字同处 44px 行，垂直对齐；点击触发 closePanel → IPC 关闭）
      var backBtn = document.createElement("div");
      backBtn.style.cssText =
        "position:absolute;left:12px;top:" + SAFE_TOP + "px;bottom:0;width:44px;display:flex;" +
        "align-items:center;justify-content:center;cursor:pointer;";
      backBtn.innerHTML =
        '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5">' +
        '<path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>';
      backBtn.onclick = closePanel;
      // 标题文字
      var titleEl = document.createElement("span");
      titleEl.textContent = TITLE;
      bar.appendChild(backBtn);
      bar.appendChild(titleEl);
      document.documentElement.style.backgroundColor = "#000";
      document.body.style.backgroundColor = "#000";
      document.body.appendChild(mask);
      document.body.appendChild(bar);
      document.body.style.paddingTop = TOTAL_H + "px";
      return true;
    }} catch (e) {{ return false; }}
  }}
  function keep() {{
    try {{
      if (!document.body) {{ setTimeout(keep, 100); return; }}
      var bar = document.getElementById("__bili_real_titlebar__");
      var mask = document.getElementById("__bili_real_titlebar_mask__");
      if (!bar || !mask) {{ mount(); return; }}
      // SPA 可能重置 body 样式，持续保证 paddingTop
      if (__totalH && document.body.style.paddingTop !== __totalH + "px") {{
        document.body.style.paddingTop = __totalH + "px";
      }}
    }} catch (e) {{}}
  }}
  // 关闭黑抽面板（返回按钮 / Android 系统返回键共用）
  // 直接通过 Tauri IPC 调用关闭命令，不再用 close-activity:// 导航方案
  // （iOS WKWebView 只为 http/https 触发 on_navigation，自定义 scheme 会被静默忽略）。
  function closePanel() {{
    window.__TAURI_INTERNALS__.invoke("close_real_activity_panel");
  }}
  ensureViewportFit();
  mount();
  // Android 系统返回键拦截：压入哨兵记录 → WryActivity 返回回调判定 canGoBack()=true
  // → goBack() → 触发本页 popstate → closePanel()。Rust/tao 在 Android 收不到返回键，
  // 只能靠 WebView 历史栈拦截。
  (function installAndroidBackGuard() {{
    try {{
      if (!/Android/i.test(navigator.userAgent || "")) return;
      if (window.__bili_real_back_guard) return;
      window.__bili_real_back_guard = true;
      history.pushState({{ __biliBack: true }}, "");
      window.addEventListener("popstate", function () {{
        closePanel();
      }});
    }} catch (e) {{}}
  }})();
  setInterval(keep, 400);
}})();"##
    )
}

/// 把 "name=value" 形式的登录 Cookie 转成 WebView 原生 Cookie。
/// 原生写入先于页面导航，避免仅靠 document.cookie 时首个请求可能取不到 Cookie。
#[cfg(any(desktop, target_os = "ios"))]
fn build_bili_cookie(raw: &str) -> Option<tauri::webview::Cookie<'static>> {
    let (name, value) = raw.split_once('=')?;
    if name.is_empty() {
        return None;
    }
    Some(
        tauri::webview::Cookie::build((name.to_string(), value.to_string()))
            .domain(".bilibili.com")
            .path("/")
            .secure(true)
            .build(),
    )
}

/// 把当前账号 Cookie 写入 WebView，并清掉同名的历史残留。
///
/// B站 csrf 校验要求 payload 里的 csrf 与请求实际携带的 bili_jct 一致：
/// 页面 JS 从 document.cookie 读 bili_jct 拼 payload，而请求头里的 Cookie 由网络层按
/// domain/path 匹配拼装。WebView 持久化目录里若残留不同 domain（.bilibili.com、
/// .live.bilibili.com、host-only）或不同 path 的同名 Cookie，就会出现"页面读到的值"与
/// "请求带上的值"不是同一个，服务端返回 csrf 校验失败。因此先按名字删除所有命中项，
/// 再写入唯一的 .bilibili.com 版本。
#[cfg(any(desktop, target_os = "ios"))]
fn apply_bili_cookies(webview: &tauri::Webview, cookies: &[String]) {
    let names: Vec<&str> = cookies
        .iter()
        .filter_map(|raw| raw.split_once('=').map(|(name, _)| name))
        .filter(|name| !name.is_empty())
        .collect();
    if names.is_empty() {
        return;
    }
    // 清理历史残留：同名 Cookie 会按 domain/path 各自随请求发送，导致 csrf 与 Cookie 不一致
    for url in [
        "https://www.bilibili.com/",
        "https://live.bilibili.com/",
        "https://api.bilibili.com/",
    ] {
        let Ok(url) = url.parse::<tauri::Url>() else {
            continue;
        };
        let Ok(existing) = webview.cookies_for_url(url) else {
            continue;
        };
        for cookie in existing {
            if names.contains(&cookie.name()) {
                let _ = webview.delete_cookie(cookie);
            }
        }
    }
    for raw in cookies {
        if let Some(cookie) = build_bili_cookie(raw) {
            let _ = webview.set_cookie(cookie);
        }
    }
}

/// 打开真实 B站 活动页（无 mock，真实交易）。
/// 与模拟器的外部模拟器活动完全独立：不拦截登录，
/// 标题栏带返回按钮（点击通过 IPC 调用 close_real_activity_panel 关闭面板）。
/// config.cookies: ["k=v", "k2=v2"]，将软件当前登录账号的 B站 Cookie 注入到 WebView，
/// 使 live.bilibili.com / .bilibili.com 请求自动携带登录态。
#[tauri::command]
async fn open_real_activity_panel(app: tauri::AppHandle, config: Value) -> Result<(), String> {
    let url = config
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or("缺少 url")?;
    let title = config
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("活动");
    let cookies: Vec<String> = config
        .get("cookies")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let parsed_url: tauri::Url = url
        .parse()
        .map_err(|e| format!("活动 URL 解析失败: {}", e))?;
    // 标题栏顶部偏移：黑抽页铺满整个页面（与模拟器"活动页"不同，无顶部留空）。
    // 桌面端子 WebView 面板已下移到自定义窗口标题栏之下，标题栏贴子面板顶（0）；
    // 移动端窗口天然全屏，标题栏贴在安全区顶部（0），内容铺满整个页面。
    let title_bar_script = {
        #[cfg(desktop)]
        {
            real_activity_title_bar_script(title, 0.0)
        }
        #[cfg(not(desktop))]
        {
            real_activity_title_bar_script(title, 0.0)
        }
    };

    // 构建 Cookie 注入初始化脚本（在页面任何脚本之前运行，保证首次请求就带 Cookie）
    let cookie_script = if cookies.is_empty() {
        String::new()
    } else {
        let escaped_cookies: Vec<String> = cookies
            .iter()
            .map(|c| {
                c.replace('\\', "\\\\")
                    .replace('\'', "\\'")
                    .replace('\n', "\\n")
                    .replace('\r', "")
            })
            .collect();
        format!(
            r##"(function() {{
  var __cookies = [{}];
  var __patched = {{}};
  try {{
    for (var i = 0; i < __cookies.length; i++) {{
      var parts = __cookies[i].split("=");
      if (parts.length < 2) continue;
      var name = parts.shift();
      var val = parts.join("=");
      if (!name) continue;
      __patched[name] = val;
      // 先清掉同名旧 Cookie（含 host-only 和 .live 域名下的历史残留），
      // 否则 WebView 持久化目录里不同域名/不同账号的 bili_jct 会被页面读到旧值，
      // 导致 payload 里的 csrf 与实际请求携带的 Cookie 不一致（csrf 校验失败）。
      try {{ document.cookie = name + "=; path=/; max-age=0"; }} catch(e) {{}}
      try {{ document.cookie = name + "=; path=/; max-age=0; domain=.live.bilibili.com"; }} catch(e) {{}}
      var attrs = "; path=/; domain=.bilibili.com";
      if (location.protocol === "https:") attrs += "; secure; samesite=none";
      try {{ document.cookie = name + "=" + val + attrs; }} catch(e) {{}}
    }}
    // B站活动页部分模块会优先读取 window.__custom_cookie，作为 Cookie 写入失败时的兜底
    window.__custom_cookie = Object.assign({{}}, window.__custom_cookie || {{}}, __patched);
  }} catch(e) {{}}
}})();
"##,
            escaped_cookies
                .iter()
                .map(|c| format!("'{}'", c))
                .collect::<Vec<_>>()
                .join(",")
        )
    };

    #[cfg(desktop)]
    {
        let Some(main_window) = app.get_window("main") else {
            return Err("找不到主窗口".into());
        };
        // 清理上次可能残留的面板（若上次未正常关闭，残留面板命中后只 set_focus 会导致
        // 第二次"打不开、无反应"，且其位置/渲染异常会盖住软件窗口标题栏）。
        // 黑抽每次打开都是全新页面，这里总是关闭旧的再新建。
        if let Some(wv) = main_window
            .webviews()
            .iter()
            .find(|w| w.label() == REAL_ACTIVITY_PANEL_LABEL)
        {
            let _ = wv.close();
        }

        // 真实活动页：宽度与"模拟器页面"（min(窗口宽, 页面最大宽度) 水平居中）保持一致，
        // 高度铺满自定义窗口标题栏之下；下移避免盖住软件窗口标题栏。
        // 标题栏高度来自 page-config.json（单一源头，与 WindowTitleBar / SafeAreaStyler 一致）。
        let scale = main_window.scale_factor().map_err(|e| e.to_string())?;
        let phys = main_window.inner_size().map_err(|e| e.to_string())?;
        let w = phys.width as f64 / scale;
        let h = phys.height as f64 / scale;
        let tb = desktop_titlebar_h();
        let panel_w = if w < page_max_width() { w } else { page_max_width() };
        let position = tauri::LogicalPosition::new((w - panel_w) / 2.0, tb);
        let size = tauri::LogicalSize::new(panel_w, (h - tb).max(0.0));

        // 拼接所有初始化脚本：先注 Cookie，再挂标题栏。
        // 关闭由标题栏脚本通过 IPC 调用 close_real_activity_panel 完成（close-activity:// 旧导航方案已废弃）
        let init_script = format!("{}\n{}", cookie_script, title_bar_script);
        // 先在空白页写入原生 Cookie，再导航到活动页，保证页面的首个请求就能带上 bili_jct。
        let blank_url: tauri::Url = "about:blank".parse().map_err(|e| format!("{:?}", e))?;
        let builder = WebviewBuilder::new(
            REAL_ACTIVITY_PANEL_LABEL,
            WebviewUrl::External(blank_url),
        )
        .initialization_script(&init_script);

        let webview = main_window
            .add_child(builder, position, size)
            .map_err(|e| format!("创建真实活动面板失败: {}", e))?;
        apply_bili_cookies(&webview, &cookies);
        webview
            .navigate(parsed_url)
            .map_err(|e| format!("打开真实活动页失败: {}", e))?;
        let _ = webview.set_focus();
        Ok(())
    }

    #[cfg(target_os = "android")]
    {
        // Android 官方多窗口机制：黑抽页也是独立 Activity（activity_name 指定类名）。
        // 打开 = startActivity 压栈；关闭 = JNI finish()；系统返回键由 WryActivity 原生处理。
        // 窗口被 finish 后触发 Destroyed 并释放 label，正常路径下这里不会"已存在"；
        // 仅当面板仍在前台（未 finish）时命中，此时重新导航刷新页面即可。
        if app.get_webview_window(REAL_ACTIVITY_PANEL_LABEL).is_some() {
            eprintln!("[BILI-ANDROID] open_real_activity_panel: 面板已存在，navigate 刷新");
            if let Some(panel) = app.get_webview_window(REAL_ACTIVITY_PANEL_LABEL) {
                let _ = panel.navigate(parsed_url);
            }
            return Ok(());
        }

        eprintln!("[BILI-ANDROID] open_real_activity_panel: 首次创建面板（独立 Activity）");
        let init_script = format!("{}\n{}", cookie_script, title_bar_script);
        let builder = WebviewWindowBuilder::new(
            &app,
            REAL_ACTIVITY_PANEL_LABEL,
            WebviewUrl::External(parsed_url),
        )
        .activity_name("RealActivityPanelActivity")
        .initialization_script(&init_script);

        // 新窗口创建时即 startActivity，自动成为前台全屏内容
        let panel = builder
            .build()
            .map_err(|e| format!("创建真实活动面板失败: {}", e))?;
        let _ = panel.set_focus();
        Ok(())
    }

    #[cfg(target_os = "ios")]
    {
        // iOS：tao 关闭窗口不触发 Destroyed，label 无法释放 → 不能重复创建销毁。
        // 采用"创建一次 + 复用"：窗口常驻，关闭仅隐藏（见 hide_mobile_panel）。
        if let Some(panel) = app.get_webview_window(REAL_ACTIVITY_PANEL_LABEL) {
            // 每次打开都重新导航：WKWebView 窗口被隐藏后可能被系统挂起/冻结，
            // 复用旧页面会出现按钮无响应等异常（如黑抽页"已确认风险"按钮）。
            // 重新加载保证页面功能始终正常。
            apply_bili_cookies(panel.as_ref(), &cookies);
            let _ = panel.navigate(parsed_url);
            let _ = panel.show();
            let _ = panel.set_focus();
            return Ok(());
        }

        let init_script = format!("{}\n{}", cookie_script, title_bar_script);
        let blank_url: tauri::Url = "about:blank".parse().map_err(|e| format!("{:?}", e))?;
        let builder = WebviewWindowBuilder::new(
            &app,
            REAL_ACTIVITY_PANEL_LABEL,
            WebviewUrl::External(blank_url),
        )
        .initialization_script(&init_script);

        let panel = builder
            .build()
            .map_err(|e| format!("创建真实活动面板失败: {}", e))?;
        apply_bili_cookies(panel.as_ref(), &cookies);
        panel
            .navigate(parsed_url)
            .map_err(|e| format!("打开真实活动页失败: {}", e))?;
        let _ = panel.show();
        let _ = panel.set_focus();
        Ok(())
    }
}

/// 关闭真实活动面板（供标题栏脚本通过 Tauri IPC 调用）
#[tauri::command]
async fn close_real_activity_panel(app: tauri::AppHandle) -> Result<(), String> {
    let _ = app.emit_to("main", "real-activity-panel-closed", ());
    // 桌面端：子 WebView 面板
    #[cfg(desktop)]
    if let Some(main_window) = app.get_window("main") {
        if let Some(wv) = main_window
            .webviews()
            .iter()
            .find(|w| w.label() == REAL_ACTIVITY_PANEL_LABEL)
        {
            let _ = wv.close();
        }
    }
    // 移动端：
    //  - Android：JNI finish() 面板 Activity → 触发 Destroyed → label 释放、返回栈回退到模拟器
    //  - iOS：仅隐藏（复用策略，不销毁窗口，避免 label 永久泄漏导致无法再次打开）
    #[cfg(target_os = "android")]
    {
        eprintln!("[BILI-ANDROID] close_real_activity_panel: finish Activity");
        android_finish_activity(&app, REAL_ACTIVITY_PANEL_LABEL);
    }
    #[cfg(target_os = "ios")]
    hide_mobile_panel(&app, REAL_ACTIVITY_PANEL_LABEL);
    Ok(())
}

// ==================== 展示画布（直播姬「浏览器源」） ====================
// 不再是独立 Tauri 窗口，而由 server.rs 的本地 HTTP+WS 服务器静态提供 out/ 下展示页
// （http://127.0.0.1:25100/display），供直播姬浏览器源加载，实现完全透明叠加。
// 展示画布布局 / 动态事件由主窗口经 broadcast_display 命令广播到所有 WS 客户端
// （直播姬源、编辑 iframe）。编辑/测试通过 APP 内模态框 iframe（/display?mode=edit），不再新建窗口。
mod server;

// ==================== 原始录屏（礼物自动录屏） ====================
// 仅 Windows：抓 WSA 里 B 站 APP 窗口（Windows Graphics Capture）→ 裁掉标题栏 →
// Media Foundation SinkWriter 编 H.264 mp4 落盘到 exe 同级「礼物录屏」。
// WSA 控制、adb 探测、标题栏 overlay 分别见 wsa.rs / overlay.rs。
#[cfg(windows)]
pub mod recorder;
#[cfg(windows)]
mod overlay;
#[cfg(windows)]
mod wsa;
// 录屏环境初始化：检测 WSA / adb / B 站 APP 是否就绪，并提供一键下载安装
#[cfg(windows)]
mod setup;

// 点歌机本地音乐控制桥：常驻 PowerShell worker 读状态/播放（酷狗 / QQ音乐 / 网易云）
mod music;

// 客户端会话状态 / 偏好的本地持久化（原子写 + 凭证单调合并 + 回读校验，见文件头说明）
mod client_state;

// 网易云桌面宠物帧中转（内置本地 HTTP 服务，供画布投影）
mod pet_relay;

/// 弹出原生文件选择框，让用户为本账号指定"入场动画"视频文件。
/// 返回所选文件的绝对路径；用户取消时返回 null。
#[tauri::command]
fn pick_video_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use rfd::FileDialog;
        let _ = app;
        Ok(FileDialog::new()
            .set_title("选择入场动画视频")
            .add_filter("视频文件", &["mp4", "webm", "mov", "mkv"])
            .add_filter("所有文件", &["*"])
            .pick_file()
            .map(|p| p.to_string_lossy().into_owned()))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(None)
    }
}

/// 检测哔哩哔哩直播姬是否正在运行。
/// 按进程映像名精确匹配（`livehime.exe` / `哔哩哔哩直播姬.exe`），不模糊匹配，
/// 避免误中本应用（bili-live）或直播姬的浏览器源子进程（bililive_browser）。
/// 直播姬运行中会在退出时把内存里的场景配置写回文件、覆盖我们刚写入的浏览器源，
/// 因此一键添加前必须先确认它没在运行。
#[tauri::command]
fn is_bililive_running() -> bool {
    #[cfg(windows)]
    {
        wsa::process_ids("livehime.exe").len() > 0
            || wsa::process_ids("哔哩哔哩直播姬.exe").len() > 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

// ==================== 更新系统 ====================

/// 检查原生包更新（三平台通用）
/// 前端传入服务器地址，Rust 请求 versions.json，比对本地版本号。
/// versions.json 由 CI 在 publish-artifacts 步骤生成，包含 version 字段（原生版本号）
/// 和各平台日期。本地版本号从 app.package_info() 获取（tauri.conf.json 的 version）。
#[tauri::command]
async fn check_native_update(app: tauri::AppHandle, server_url: String) -> Result<Value, String> {
    // 复用全局 client（连接池复用），10s 超时
    let versions: Value = with_timeout(10, async {
        let resp = shared_client()
            .get(format!("{}/artifacts/versions.json", server_url))
            .send()
            .await
            .map_err(|e| format!("请求版本信息失败: {}", e))?;
        resp.json()
            .await
            .map_err(|e| format!("解析版本信息失败: {}", e))
    })
    .await?;

    let server_version = versions
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let current_version = app.package_info().version.to_string();

    #[cfg(target_os = "windows")]
    let platform = "windows";
    #[cfg(target_os = "android")]
    let platform = "android";
    #[cfg(target_os = "ios")]
    let platform = "ios";

    let date = versions.get(platform).and_then(|v| v.as_str()).unwrap_or("");

    Ok(serde_json::json!({
        "hasUpdate": !server_version.is_empty() && server_version != current_version,
        "currentVersion": current_version,
        "serverVersion": server_version,
        "platform": platform,
        "date": date,
    }))
}

/// 更新缓存文件名统一前缀：带上产品名，与 cache 目录里其它文件（WebView 缓存、其它模块）
/// 明确区分；cleanup 只认这个前缀，绝不会误删别的文件。
const UPDATE_FILE_PREFIX: &str = "B瓜-更新-";

/// 把版本号清洗成可用于文件名的片段：只保留 ASCII 字母数字与 `.` `-` `+` `_`，
/// 其它字符（路径分隔符、Windows 非法字符、空白等）一律替换成 `_`，截断到 64 字符；
/// 避免 `update-<version>` 直接拼名带来的路径穿越（`..\`）、非法文件名等问题。
fn sanitize_update_version(version: Option<&str>) -> String {
    let raw = version.map(|s| s.trim()).unwrap_or("");
    let replaced: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned: String = replaced
        .trim_matches('.')
        .chars()
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

/// 构造更新缓存文件名：`B瓜-更新-<版本>.<ext>`（如 `B瓜-更新-0.3.8.exe.download`）。
fn update_cache_file_name(version: Option<&str>, ext: &str) -> String {
    format!("{}{}.{}", UPDATE_FILE_PREFIX, sanitize_update_version(version), ext)
}

/// 校验内存中的 Windows PE 文件头（`MZ` + `e_lfanew` 处 `PE\0\0`），
/// 防止把错误页 HTML / 截断文件当成安装包替换正式 exe。
#[cfg(target_os = "windows")]
fn is_valid_pe_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 0x40 || &bytes[0..2] != b"MZ" {
        return false;
    }
    let off = u32::from_le_bytes([bytes[0x3C], bytes[0x3D], bytes[0x3E], bytes[0x3F]]) as usize;
    match off.checked_add(4) {
        Some(end) if end <= bytes.len() => &bytes[off..end] == b"PE\0\0",
        _ => false,
    }
}

/// 校验磁盘上的文件是否为有效 Windows PE（只读文件头，不加载整文件）。
#[cfg(target_os = "windows")]
fn is_valid_pe_file(path: &std::path::Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return false };
    let mut dos = [0u8; 0x40];
    if f.read_exact(&mut dos).is_err() || &dos[0..2] != b"MZ" {
        return false;
    }
    let off = u32::from_le_bytes([dos[0x3C], dos[0x3D], dos[0x3E], dos[0x3F]]);
    let mut sig = [0u8; 4];
    if f.seek(SeekFrom::Start(off as u64)).is_err() || f.read_exact(&mut sig).is_err() {
        return false;
    }
    &sig == b"PE\0\0"
}

/// 清理 app cache 中的旧原生更新安装包，仅保留当前版本文件。
/// 只匹配本产品自己生成的缓存文件名：`B瓜-更新-<版本>.<ext>` 以及对应的 `.tmp` 残留，
/// 其它文件（WebView 缓存、其它插件/模块写进来的文件）一律不动。
/// - keep 为 None 时清理全部；为 Some 时保留该文件（当前下载目标）
/// 三端共用：Android/iOS 的 apk/ipa 与 Windows 的 exe.download 均下载到 app cache。
fn cleanup_native_update_cache(cache_dir: &std::path::Path, ext: &str, keep: Option<&str>) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else { return };
    let suffix = format!(".{}", ext);
    let tmp_suffix = format!(".{}.tmp", ext);
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with(UPDATE_FILE_PREFIX) {
            continue;
        }
        let is_final = name.ends_with(&suffix);
        let is_tmp = name.ends_with(&tmp_suffix);
        if !(is_final || is_tmp) {
            continue;
        }
        if is_final && Some(name.as_str()) == keep {
            continue;
        }
        let _ = std::fs::remove_file(&path);
    }
}

/// 原生更新安装包下载进度事件（`native-update-progress`）：前端更新卡片圆形按钮据此显示百分比。
#[cfg(any(target_os = "windows", target_os = "android", target_os = "ios"))]
#[derive(Clone, serde::Serialize)]
struct NativeUpdateProgress {
    downloaded: u64,
    total: u64,
}

/// 流式下载 URL 并节流广播 `native-update-progress` 进度事件。
/// Windows / Android / iOS 的原生更新命令共用，返回 (HTTP 状态, Content-Length, 完整字节)。
#[cfg(any(target_os = "windows", target_os = "android", target_os = "ios"))]
async fn download_bytes_with_progress(
    app: &tauri::AppHandle,
    url: &str,
    what: &str,
) -> Result<(reqwest::StatusCode, Option<u64>, Vec<u8>), String> {
    let mut resp = shared_client()
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载{}失败: {}", what, e))?;
    let status = resp.status();
    let total = resp.content_length();
    let total_hint = total.unwrap_or(0);
    // 预分配上限 16MB：避免超大包被提前整块分配，同时减少小包反复扩容
    let mut bytes: Vec<u8> = Vec::with_capacity(total_hint.min(16 * 1024 * 1024) as usize);
    let mut downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    let _ = app.emit(
        "native-update-progress",
        NativeUpdateProgress { downloaded: 0, total: total_hint },
    );
    loop {
        let chunk = resp
            .chunk()
            .await
            .map_err(|e| format!("读取{}数据失败: {}", what, e))?;
        let Some(chunk) = chunk else { break };
        bytes.extend_from_slice(&chunk);
        downloaded += chunk.len() as u64;
        // 约每 150ms 广播一次，避免高频 chunk 触发大量跨进程事件
        if last_emit.elapsed() >= std::time::Duration::from_millis(150) {
            last_emit = std::time::Instant::now();
            let _ = app.emit(
                "native-update-progress",
                NativeUpdateProgress { downloaded, total: total_hint },
            );
        }
    }
    // 收尾补齐：无 Content-Length 时用实际下载量兜底，前端可显示到 100%
    let _ = app.emit(
        "native-update-progress",
        NativeUpdateProgress { downloaded, total: total.unwrap_or(downloaded) },
    );
    Ok((status, total, bytes))
}

/// Android：仅下载 APK 到 app cache 目录，返回文件路径
/// 前端拿到路径后交给 tauri-plugin-android-installer 的 install() 触发系统安装器。
/// 拆分原因：支持"静默后台先下载，用户点击按钮再安装"的统一用户体验。
/// 缓存策略：按版本号命名（B瓜-更新-<version>.apk，带产品前缀），同版本已存在则直接复用，避免每次检查重复下载。
#[cfg(target_os = "android")]
#[tauri::command]
async fn download_apk(app: tauri::AppHandle, url: String, version: Option<String>) -> Result<String, String> {
    // 0. 准备缓存目录
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("获取缓存目录失败: {}", e))?;
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("创建缓存目录失败: {}", e))?;

    // 版本化文件名（带产品前缀，避免与其它文件混淆且 cleanup 不会误删）：同版本复用本地缓存
    let file_name = update_cache_file_name(version.as_deref(), "apk");
    let apk_path = cache_dir.join(&file_name);

    // 已有同版本缓存（非空文件）→ 直接复用，跳过重复下载
    if apk_path.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(apk_path.to_string_lossy().to_string());
    }

    // 1. 下载 APK（复用全局 client；600s 整体超时；流式进度供前端圆形按钮显示百分比）
    let (status, _content_len, bytes) =
        with_timeout(600, download_bytes_with_progress(&app, &url, "APK")).await?;

    // 保存前校验 HTTP 状态（下载失败时不写入损坏文件）
    if !status.is_success() {
        return Err(format!("下载 APK 失败: HTTP {}", status.as_u16()));
    }

    // 2. 保存到 app cache 目录
    std::fs::write(&apk_path, &bytes).map_err(|e| format!("写入 APK 文件失败: {}", e))?;

    // 3. 清理旧版本缓存（仅清本产品前缀 B瓜-更新-* 的文件，保留当前版本）
    cleanup_native_update_cache(&cache_dir, "apk", Some(&file_name));

    Ok(apk_path.to_string_lossy().to_string())
}

/// Android：重启 APP
/// 流程：AlarmManager.set(100ms 后拉起本包 LAUNCHER Activity) → 立即 killProcess(...)
/// 系统会在 100ms 后启动一个全新进程，等同于冷启动，新前端 bundle 生效。
#[cfg(target_os = "android")]
#[tauri::command]
fn restart_app(app: tauri::AppHandle) -> Result<(), String> {
    use jni::objects::JValue;

    let main_wv = app.get_webview("main").ok_or("找不到主 webview")?;
    main_wv.with_webview(move |platform_wv| {
        platform_wv.jni_handle().exec(move |env, activity, _webview| {
            if activity.is_null() {
                eprintln!("[BILI-RESTART] activity 为空");
                return;
            }

            // 1. 获取包名
            let pkg_obj = match env.call_method(activity, "getPackageName", "()Ljava/lang/String;", &[]) {
                Ok(v) => v.l().unwrap_or(jni::objects::JObject::null()),
                Err(e) => { eprintln!("[BILI-RESTART] getPackageName 失败: {e}"); return; }
            };
            let pkg_str: String = if pkg_obj.is_null() {
                eprintln!("[BILI-RESTART] getPackageName 返回空");
                return;
            } else {
                env.get_string(&pkg_obj.into()).map(|s| s.into()).unwrap_or_default()
            };

            // 2. 用 PackageManager.getLaunchIntentForPackage(pkg) 获取启动本 APP 的 Intent
            //    这是最简单可靠的方式（不用 hardcode Activity 类名）
            let pm_obj = match env.call_method(
                activity,
                "getPackageManager",
                "()Landroid/content/pm/PackageManager;",
                &[],
            ) {
                Ok(v) => v.l().unwrap_or(jni::objects::JObject::null()),
                Err(e) => { eprintln!("[BILI-RESTART] getPackageManager 失败: {e}"); return; }
            };
            if pm_obj.is_null() {
                eprintln!("[BILI-RESTART] PackageManager 为空");
                return;
            }
            let pkg_jstr = match env.new_string(&pkg_str) {
                Ok(s) => s,
                Err(e) => { eprintln!("[BILI-RESTART] new_string pkg 失败: {e}"); return; }
            };
            let intent_obj = match env.call_method(
                &pm_obj,
                "getLaunchIntentForPackage",
                "(Ljava/lang/String;)Landroid/content/Intent;",
                &[JValue::Object(&pkg_jstr)],
            ) {
                Ok(v) => v.l().unwrap_or(jni::objects::JObject::null()),
                Err(e) => { eprintln!("[BILI-RESTART] getLaunchIntentForPackage 失败: {e}"); return; }
            };
            if intent_obj.is_null() {
                eprintln!("[BILI-RESTART] launch intent 为空");
                return;
            }
            // FLAG_ACTIVITY_CLEAR_TOP | FLAG_ACTIVITY_NEW_TASK：确保新 Activity 覆盖整个返回栈
            const FLAGS: i32 = 0x00008000 | 0x10000000; // CLEAR_TOP | NEW_TASK
            if let Err(e) = env.call_method(&intent_obj, "addFlags", "(I)Landroid/content/Intent;", &[JValue::Int(FLAGS)]) {
                eprintln!("[BILI-RESTART] addFlags 失败: {e}");
                return;
            }

            // 3. 包装 Intent 为 PendingIntent.getBroadcast → 用 AlarmManager.RTC_WAKEUP 设 150ms 后触发
            //    使用 PendingIntent.getActivity 直接拉起 Activity
            let context_class = match env.find_class("android/content/Context") {
                Ok(c) => c,
                Err(e) => { eprintln!("[BILI-RESTART] find_class Context 失败: {e}"); return; }
            };
            let alarm_service_field = match env.get_static_field(context_class, "ALARM_SERVICE", "Ljava/lang/String;") {
                Ok(f) => f,
                Err(e) => { eprintln!("[BILI-RESTART] ALARM_SERVICE field 失败: {e}"); return; }
            };
            let alarm_service_jstr = match alarm_service_field.l() {
                Ok(s) => s,
                Err(e) => { eprintln!("[BILI-RESTART] ALARM_SERVICE get 失败: {e}"); return; }
            };
            // 显式标注 String：否则两个 .into()（JObject→JString、JavaStr→String）
            // 在 unwrap_or_default 下会推断塌缩成 ()，编译失败
            let alarm_service: String = if alarm_service_jstr.is_null() {
                eprintln!("[BILI-RESTART] ALARM_SERVICE 为空");
                return;
            } else {
                env.get_string(&alarm_service_jstr.into()).map(|s| s.into()).unwrap_or_default()
            };
            let alarm_service_arg = match env.new_string(&alarm_service) {
                Ok(s) => s,
                Err(e) => { eprintln!("[BILI-RESTART] new_string alarm_service 失败: {e}"); return; }
            };
            let am_obj = match env.call_method(
                activity,
                "getSystemService",
                "(Ljava/lang/String;)Ljava/lang/Object;",
                &[JValue::Object(&alarm_service_arg)],
            ) {
                Ok(v) => v.l().unwrap_or(jni::objects::JObject::null()),
                Err(e) => { eprintln!("[BILI-RESTART] getSystemService 失败: {e}"); return; }
            };
            if am_obj.is_null() {
                eprintln!("[BILI-RESTART] AlarmManager 为空");
                return;
            }

            // 4. 创建 PendingIntent.getActivity
            let pi_class = match env.find_class("android/app/PendingIntent") {
                Ok(c) => c,
                Err(e) => { eprintln!("[BILI-RESTART] find_class PendingIntent 失败: {e}"); return; }
            };
            // requestCode = 12345（任意值，唯一即可）
            const REQUEST_CODE: i32 = 12345;
            // flags: FLAG_IMMUTABLE (0x04000000)
            const PI_FLAGS: i32 = 0x04000000; // FLAG_IMMUTABLE
            let current_time = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64 + 150) // 150ms 后
                .unwrap_or(150);

            let pi_obj = match env.call_static_method(
                pi_class,
                "getActivity",
                "(Landroid/content/Context;ILandroid/content/Intent;I)Landroid/app/PendingIntent;",
                &[
                    JValue::Object(activity),
                    JValue::Int(REQUEST_CODE),
                    JValue::Object(&intent_obj),
                    JValue::Int(PI_FLAGS),
                ],
            ) {
                Ok(v) => v.l().unwrap_or(jni::objects::JObject::null()),
                Err(e) => { eprintln!("[BILI-RESTART] PendingIntent.getActivity 失败: {e}"); return; }
            };
            if pi_obj.is_null() {
                eprintln!("[BILI-RESTART] PendingIntent 为空");
                return;
            }

            // 5. AlarmManager.set(RTC_WAKEUP, triggerAtMillis, pi)
            const RTC_WAKEUP: i32 = 0;
            if let Err(e) = env.call_method(
                &am_obj,
                "set",
                "(IJLandroid/app/PendingIntent;)V",
                &[
                    JValue::Int(RTC_WAKEUP),
                    JValue::Long(current_time),
                    JValue::Object(&pi_obj),
                ],
            ) {
                eprintln!("[BILI-RESTART] AlarmManager.set 失败: {e}");
                return;
            }

            // 6. 立即杀掉自己（Process.killProcess(Process.myPid())）
            let proc_class = match env.find_class("android/os/Process") {
                Ok(c) => c,
                Err(e) => { eprintln!("[BILI-RESTART] find_class Process 失败: {e}"); return; }
            };
            let my_pid = match env.call_static_method(&proc_class, "myPid", "()I", &[]) {
                Ok(v) => v.i().unwrap_or(0),
                Err(e) => { eprintln!("[BILI-RESTART] myPid 失败: {e}"); return; }
            };
            let _ = env.call_static_method(&proc_class, "killProcess", "(I)V", &[JValue::Int(my_pid)]);
        });
    }).map_err(|e| format!("with_webview 派发失败: {}", e))
}

/// 非 Android 平台的 restart_app（保持编译通过）
#[cfg(not(target_os = "android"))]
#[tauri::command]
fn restart_app(_app: tauri::AppHandle) -> Result<(), String> {
    Err("restart_app 仅 Android 实现；桌面端用 process 插件，iOS 无 API".into())
}

/// 非 Android 平台的 download_apk stub（保证 invoke_handler 在所有平台编译通过）
#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn download_apk(_app: tauri::AppHandle, _url: String, _version: Option<String>) -> Result<String, String> {
    Err("download_apk 仅在 Android 平台可用".into())
}

/// iOS：仅下载 IPA 到 app cache 目录，返回文件路径
/// 前端拿到路径后可再次调用或直接用 openPath 触发"Open In"面板。
/// 拆分与 download_apk 相同的目的：静默下载，用户点击按钮再打开面板。
/// 缓存策略：按版本号命名（B瓜-更新-<version>.ipa，带产品前缀），同版本已存在时直接复用，避免重复下载。
#[cfg(target_os = "ios")]
#[tauri::command]
async fn download_ipa(app: tauri::AppHandle, url: String, version: Option<String>) -> Result<String, String> {
    // 0. 准备缓存目录
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("获取缓存目录失败: {}", e))?;
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("创建缓存目录失败: {}", e))?;

    // 版本化文件名（带产品前缀，避免与其它文件混淆且 cleanup 不会误删）：同版本复用本地缓存
    let file_name = update_cache_file_name(version.as_deref(), "ipa");
    let ipa_path = cache_dir.join(&file_name);

    // 已有同版本缓存（非空文件）→ 直接复用，跳过重复下载
    if ipa_path.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(ipa_path.to_string_lossy().to_string());
    }

    // 1. 下载 IPA（复用全局 client；600s 整体超时；流式进度供前端圆形按钮显示百分比）
    let (status, _content_len, bytes) =
        with_timeout(600, download_bytes_with_progress(&app, &url, "IPA")).await?;

    // 保存前校验 HTTP 状态（下载失败时不写入损坏文件）
    if !status.is_success() {
        return Err(format!("下载 IPA 失败: HTTP {}", status.as_u16()));
    }

    // 2. 保存到 app cache 目录
    std::fs::write(&ipa_path, &bytes).map_err(|e| format!("写入 IPA 文件失败: {}", e))?;

    // 3. 清理旧版本缓存（仅清本产品前缀 B瓜-更新-* 的文件，保留当前版本）
    cleanup_native_update_cache(&cache_dir, "ipa", Some(&file_name));

    Ok(ipa_path.to_string_lossy().to_string())
}

#[cfg(not(target_os = "ios"))]
#[tauri::command]
async fn download_ipa(_app: tauri::AppHandle, _url: String, _version: Option<String>) -> Result<String, String> {
    Err("download_ipa 仅在 iOS 平台可用".into())
}

/// Windows：仅下载新版本 EXE 到 app cache 的 updates 目录，返回文件路径。
/// 与 Android download_apk 同模式：静默后台先下载，用户点击按钮再原地替换安装。
/// 不在应用所在目录生成可双击的 `<原名>-<版本>.exe`：同目录残留的新版 exe 很容易被用户
/// 直接双击运行，与正在运行的旧版形成「双进程共用同一数据目录」互相覆盖会话状态
/// （B站 refresh_token 一次性轮换 → 新 Cookie 被旧进程快照盖回 → 全账号 -101）。
/// 文件名带产品前缀 `B瓜-更新-<版本>.exe.download`（无 .exe 后缀，防误双击；也避免
/// cleanup 误删 cache 目录里其它文件），版本号会先清洗成安全字符，同版本已存在则复用。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn download_exe(app: tauri::AppHandle, url: String, version: Option<String>) -> Result<String, String> {
    // 0. 目标目录：app cache/updates（%LOCALAPPDATA%\com.bili-live.app\updates），用户不可见
    let updates_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("获取缓存目录失败: {}", e))?
        .join("updates");
    std::fs::create_dir_all(&updates_dir).map_err(|e| format!("创建更新缓存目录失败: {}", e))?;

    // 版本化文件名：B瓜-更新-<版本>.exe.download，同版本复用，避免重复下载
    let file_name = update_cache_file_name(version.as_deref(), "exe.download");
    let exe_path = updates_dir.join(&file_name);

    // 已有同版本缓存且是有效 PE 文件 → 直接复用（损坏/截断的缓存会删除重下）
    if is_valid_pe_file(&exe_path) {
        cleanup_native_update_cache(&updates_dir, "exe.download", Some(&file_name));
        return Ok(exe_path.to_string_lossy().to_string());
    }
    let _ = std::fs::remove_file(&exe_path);

    // 1. 下载新版本 EXE（复用全局 client；600s 整体超时；流式进度供前端圆形按钮显示百分比）
    let (status, content_len, bytes) =
        with_timeout(600, download_bytes_with_progress(&app, &url, "新版本")).await?;

    // 保存前校验 HTTP 状态与包完整性（失败/截断/错误页不落盘）
    if !status.is_success() {
        return Err(format!("下载新版本失败: HTTP {}", status.as_u16()));
    }
    if let Some(expected) = content_len {
        if expected != bytes.len() as u64 {
            return Err(format!(
                "下载新版本不完整: 期望 {} 字节，实际 {} 字节",
                expected,
                bytes.len()
            ));
        }
    }
    if !is_valid_pe_bytes(&bytes) {
        return Err("下载的文件不是有效的 Windows 程序（PE 头校验失败）".into());
    }

    // 2. 写入更新缓存目录：先写临时名再改名，避免半截文件被当作已下载完成复用
    let tmp_path = updates_dir.join(format!("{}.tmp", file_name));
    if let Err(e) = std::fs::write(&tmp_path, &bytes) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("写入新版本文件失败: {}", e));
    }
    if let Err(e) = std::fs::rename(&tmp_path, &exe_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("写入新版本文件失败: {}", e));
    }

    // 3. 清理旧版本下载缓存（仅清本产品前缀且同后缀的文件，保留当前版本）
    cleanup_native_update_cache(&updates_dir, "exe.download", Some(&file_name));

    Ok(exe_path.to_string_lossy().to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn download_exe(_app: tauri::AppHandle, _url: String, _version: Option<String>) -> Result<String, String> {
    Err("download_exe 仅在 Windows 平台可用".into())
}

/// Windows：原地替换更新（绿色单文件免安装方案的持久化更新）。
///
/// 背景：官方 tauri-plugin-updater 只支持 NSIS/MSI 安装包，裸 exe 更新会"假成功"——
/// 新 exe 被从临时目录直接运行，关闭后消失，旧 exe 原封不动。此命令解决该问题。
///
/// 更新策略：
///   · 新版本由 download_exe 下载到 app cache/updates 的 B瓜-更新-<版本>.exe.download
///   · 新包自身就是更新器：旧进程直接以 --in-place-update 参数启动它，然后旧进程退出
///   · 更新器等旧进程退出 → 旧版本改名为 <原名>-旧版本.exe.bak（固定一份，不可执行）
///     → 复制自身到同目录 staging → 原子 rename 替换原 exe → 重启新版本
///
/// 流程（无需把旧 exe 复制到 %TEMP% 做临时 helper）：
///  1. 以 --in-place-update <new_exe> <target_exe> <parent_pid> 启动下载好的新包
///  2. 当前进程立即退出，释放 exe 文件锁
///  3. 新包（更新器模式）等旧进程退出 → 复制自身到同目录 staging → 旧版本改名备份
///     → staging 原子替换原 exe → 启动正式 exe → 自己退出
///  4. 新版本启动后（setup）删除缓存里与自己同版本的安装包
#[cfg(target_os = "windows")]
#[tauri::command]
fn apply_in_place_update(new_exe_path: String) -> Result<(), String> {
    use std::path::PathBuf;

    let current = std::env::current_exe().map_err(|e| format!("获取当前 exe 路径失败: {}", e))?;
    let new_exe = PathBuf::from(&new_exe_path);
    if !new_exe.is_file() {
        return Err(format!("新版本文件不存在: {}", new_exe_path));
    }
    if !is_valid_pe_file(&new_exe) {
        return Err("新版本文件不是有效的 Windows 程序（PE 头校验失败）".into());
    }
    if current.canonicalize().ok() == new_exe.canonicalize().ok() {
        return Err("新版本文件与当前文件相同".into());
    }

    // 直接让下载好的新包以更新器模式启动（CreateProcess 不要求 .exe 后缀），
    // 替换逻辑随新版本一起走，旧进程无需复制自身到 %TEMP%。
    std::process::Command::new(&new_exe)
        .arg("--in-place-update")
        .arg(&new_exe)
        .arg(&current)
        .arg(std::process::id().to_string())
        .spawn()
        .map_err(|e| format!("启动更新器失败: {}", e))?;

    // 当前进程立即退出，释放 exe 文件锁，更新器等待退出后替换
    std::process::exit(0);
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn apply_in_place_update(_new_exe_path: String) -> Result<(), String> {
    Err("apply_in_place_update 仅在 Windows 平台可用".into())
}

// ==================== 原始录屏（命令层） ====================
// 职责划分：**前端当"触发脑"**（阈值比较、15 秒尾窗计时、礼物名累积与文件名字串生成），
// 这里只当"执行器"：拉 WSA / 两阶段进房 / 挂 overlay / 开录 / 收尾命名。

/// 原始录屏会话。`dir` 在开始监听时定下、收尾时复用，避免中途写入权限变化导致产物找不到。
#[cfg(windows)]
struct RawSession {
    dir: Option<std::path::PathBuf>,
    room_id: Option<i64>,
}

#[cfg(windows)]
static RAW_SESSION: std::sync::Mutex<RawSession> = std::sync::Mutex::new(RawSession {
    dir: None,
    room_id: None,
});

/// 录屏状态快照（`wsa-recording:state` 事件负载）。`recording` 态由前端决定（它才是触发脑），
/// 这里只报 WSA 侧的状态：`idle` / `starting` / `listening` / `error`。
#[cfg(windows)]
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RecState {
    state: String,
    room_id: Option<i64>,
    error: Option<String>,
}

#[cfg(windows)]
fn emit_rec_state(app: &tauri::AppHandle, state: &str, room_id: Option<i64>, error: Option<&str>) {
    let _ = app.emit(
        "wsa-recording:state",
        RecState {
            state: state.to_string(),
            room_id,
            error: error.map(str::to_string),
        },
    );
}

/// 开始监听：拉起 WSA + B 站 APP（两阶段进房）→ 钉窗口 → 挂标题栏 overlay。
/// 全程约 30 秒（两段各 14 秒进房等待是原型实测值），所以走 spawn_blocking，别卡住 UI 线程。
#[cfg(windows)]
#[tauri::command]
async fn start_wsa_recording(app: tauri::AppHandle, room_id: i64) -> Result<RecState, String> {
    let adb = wsa::resolve_adb(&app).await?;
    emit_rec_state(&app, "starting", Some(room_id), None);

    let raised = tauri::async_runtime::spawn_blocking(move || wsa::bring_up(adb, room_id))
        .await
        .map_err(|e| format!("DEEPLINK_FAILED::启动任务异常: {e}"))?;
    if let Err(e) = raised {
        emit_rec_state(&app, "error", Some(room_id), Some(&e));
        return Err(e);
    }

    // 标题栏 overlay 在 wsa::bring_up 里、窗口一出现就打上（不再等这里）
    let dir = recorder::resolve_output_dir(&app);
    match RAW_SESSION.lock() {
        Ok(mut g) => *g = RawSession {
            dir: Some(dir),
            room_id: Some(room_id),
        },
        Err(_) => return Err("CAPTURE_INIT_FAILED::会话状态锁异常".into()),
    }
    emit_rec_state(&app, "listening", Some(room_id), None);
    Ok(RecState {
        state: "listening".into(),
        room_id: Some(room_id),
        error: None,
    })
}

/// 停止监听：收尾还挂着的录制（按临时名保留文件）→ 销毁 overlay → 关 B 站 APP 与 WSA。
#[cfg(windows)]
#[tauri::command]
async fn stop_wsa_recording(app: tauri::AppHandle) -> Result<(), String> {
    let dir = RAW_SESSION.lock().ok().and_then(|g| g.dir.clone());
    if let Some(dir) = dir {
        let _ = tauri::async_runtime::spawn_blocking(move || recorder::stop(&dir, None)).await;
    }
    overlay::hide();
    let _ = tauri::async_runtime::spawn_blocking(wsa::shutdown).await;
    if let Ok(mut g) = RAW_SESSION.lock() {
        *g = RawSession {
            dir: None,
            room_id: None,
        };
    }
    emit_rec_state(&app, "idle", None, None);
    Ok(())
}

/// 开录：抓当前 WSA 窗口，返回录制中的临时文件路径（正式文件名在收尾时给）。
#[cfg(windows)]
#[tauri::command]
async fn start_raw_record() -> Result<String, String> {
    use windows::Win32::Foundation::HWND;

    let dir = RAW_SESSION
        .lock()
        .ok()
        .and_then(|g| g.dir.clone())
        .ok_or_else(|| "CAPTURE_INIT_FAILED::尚未开始监听，请先点「启动自动录屏」".to_string())?;
    let raw = wsa::current_window_raw()
        .ok_or_else(|| "WINDOW_NOT_FOUND::B 站 APP 窗口当前不可用".to_string())?;

    let temp = tauri::async_runtime::spawn_blocking(move || {
        recorder::start(HWND(raw as *mut std::ffi::c_void), &dir)
    })
    .await
    .map_err(|e| format!("CAPTURE_INIT_FAILED::录制任务异常: {e}"))??;

    overlay::set_recording(true);
    Ok(temp.to_string_lossy().to_string())
}

/// 收尾并命名。`file_stem` = 「日期-礼物名1-礼物名2…」——一段录制里可能先后来了好几个礼物，
/// 只有收尾时名字才是全的，所以整串由前端生成，Rust 只做非法字符过滤 + 重名追加 + 重命名。
#[cfg(windows)]
#[tauri::command]
async fn stop_raw_record(file_stem: String) -> Result<Option<String>, String> {
    let dir = RAW_SESSION
        .lock()
        .ok()
        .and_then(|g| g.dir.clone())
        .ok_or_else(|| "CAPTURE_INIT_FAILED::尚未开始监听".to_string())?;
    let stem = file_stem.trim().to_string();
    let res = tauri::async_runtime::spawn_blocking(move || {
        recorder::stop(
            &dir,
            if stem.is_empty() {
                None
            } else {
                Some(stem.as_str())
            },
        )
    })
    .await
    .map_err(|e| format!("ENCODE_FAILED::收尾任务异常: {e}"))?;

    // 无论成败，这一次录制都已经结束
    overlay::set_recording(false);
    Ok(res?.map(|p| p.to_string_lossy().to_string()))
}

/// 状态查询：热更新后前端 JS 状态会重置，用它跟 Rust 侧对齐一次界面。
#[cfg(windows)]
#[tauri::command]
fn wsa_recording_status() -> Result<RecState, String> {
    if !wsa::is_active() {
        return Ok(RecState {
            state: "idle".into(),
            room_id: None,
            error: None,
        });
    }
    let room_id = RAW_SESSION.lock().ok().and_then(|g| g.room_id);
    Ok(RecState {
        state: "listening".into(),
        room_id,
        error: None,
    })
}

/// 检测录屏环境（WSA / adb / B 站 APP）是否就绪。前端据此显示红/绿灯与开始按钮门禁。
/// APK 那一项可能要跑 adb 实测（几百毫秒），故走 `status_async` 放到阻塞线程池。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn wsa_setup_status(app: tauri::AppHandle) -> Result<setup::SetupStatus, String> {
    Ok(setup::status_async(&app).await)
}

/// 一键安装录屏环境：WSA → adb → B 站 APP，依次进行、已装则跳过。
/// 下载大体积包（WSA 约 1.5GB）耗时长，过程经 `wsa-setup:progress` 事件持续回执。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn wsa_setup_install(app: tauri::AppHandle) -> Result<setup::SetupStatus, String> {
    setup::install(app).await
}

/// 中止正在进行的安装。只是置个标志：下载循环、各步骤入口与等待循环每轮查一次，
/// 命中就尽快收手；**不删**已下载的 `.part` 与已解压的 `pkg`，下次点安装从中断处继续。
#[cfg(target_os = "windows")]
#[tauri::command]
fn wsa_setup_abort() {
    setup::request_cancel();
}

/// 产物目录的绝对路径（exe 同级「B瓜保存资源」，不可写则回退应用数据目录）。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn output_dir(app: tauri::AppHandle) -> Result<String, String> {
    Ok(recorder::output_dir_string(&app))
}

/// 在文件管理器里打开下载目录（各模块标题右侧的文件夹图标）。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn open_output_folder(app: tauri::AppHandle) -> Result<String, String> {
    let dir = recorder::resolve_output_dir(&app);
    std::process::Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("SPAWN_FAILED::打开文件夹失败：{e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

/// 把已落盘的临时文件收进产物目录。
/// 礼物截图与礼物模拟录屏都走这条：先在（已授权的）应用数据目录写盘，收尾再移进统一产物目录，
/// 避免把几 MB 的产物字节当数组塞过 IPC。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn commit_output_file(
    app: tauri::AppHandle,
    src_path: String,
    file_name: String,
) -> Result<String, String> {
    let dir = recorder::resolve_output_dir(&app);
    let dst = recorder::output_path(&dir, &file_name);
    let src = std::path::PathBuf::from(&src_path);
    if std::fs::rename(&src, &dst).is_err() {
        std::fs::copy(&src, &dst).map_err(|e| format!("COPY_FAILED::移动失败：{e}"))?;
        let _ = std::fs::remove_file(&src);
    }
    Ok(dst.to_string_lossy().to_string())
}

/// 在文件管理器里打开活动素材下载目录（「活动素材下载」标题右侧的文件夹图标；已统一到产物目录）。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn open_material_folder(app: tauri::AppHandle) -> Result<String, String> {
    let dir = recorder::resolve_material_dir(&app);
    std::process::Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| format!("SPAWN_FAILED::打开文件夹失败：{e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

/// 把已落盘的临时文件收进下载目录（已统一到产物目录「B瓜保存资源」）。
/// 与 commit_output_file 同机制：前端先写应用数据目录，再由这里移过去。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn commit_material_file(
    app: tauri::AppHandle,
    src_path: String,
    file_name: String,
) -> Result<String, String> {
    let dir = recorder::resolve_material_dir(&app);
    let dst = recorder::output_path(&dir, &file_name);
    let src = std::path::PathBuf::from(&src_path);
    if std::fs::rename(&src, &dst).is_err() {
        std::fs::copy(&src, &dst).map_err(|e| format!("COPY_FAILED::移动失败：{e}"))?;
        let _ = std::fs::remove_file(&src);
    }
    Ok(dst.to_string_lossy().to_string())
}

// 非 Windows：同样名字的 stub，保证 invoke_handler 在三端都能编译过

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn start_wsa_recording(_app: tauri::AppHandle, _room_id: i64) -> Result<serde_json::Value, String> {
    Err("原始录屏仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn stop_wsa_recording(_app: tauri::AppHandle) -> Result<(), String> {
    Err("原始录屏仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn start_raw_record() -> Result<String, String> {
    Err("原始录屏仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn stop_raw_record(_file_stem: String) -> Result<Option<String>, String> {
    Err("原始录屏仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn wsa_recording_status() -> Result<serde_json::Value, String> {
    Err("原始录屏仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn wsa_setup_status() -> Result<serde_json::Value, String> {
    Err("环境初始化仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn wsa_setup_install() -> Result<serde_json::Value, String> {
    Err("环境初始化仅在 Windows 平台可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn wsa_setup_abort() {}

// 产物目录相关（桌面端文件管理器）：移动端保持存相册/分享，不走这几条

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn output_dir(_app: tauri::AppHandle) -> Result<String, String> {
    Err("产物目录仅在 Windows 桌面端可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn open_output_folder(_app: tauri::AppHandle) -> Result<String, String> {
    Err("产物目录仅在 Windows 桌面端可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn commit_output_file(
    _app: tauri::AppHandle,
    _src_path: String,
    _file_name: String,
) -> Result<String, String> {
    Err("产物目录仅在 Windows 桌面端可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn open_material_folder(_app: tauri::AppHandle) -> Result<String, String> {
    Err("素材文件夹仅在 Windows 桌面端可用".into())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn commit_material_file(
    _app: tauri::AppHandle,
    _src_path: String,
    _file_name: String,
) -> Result<String, String> {
    Err("素材文件夹仅在 Windows 桌面端可用".into())
}

/// Windows：原地替换更新器主逻辑（由下载好的新版本包自身以更新器模式运行）。
/// 参数：`--in-place-update <new_exe> <target_exe> <parent_pid>`。
/// 等旧进程退出 → 复制自身到同目录 staging → 旧版本改名为 <原名>-旧版本.exe.bak（固定一份）
/// → staging 原子替换原 exe → 启动新版本正式 exe；失败时重启旧版本。
#[cfg(target_os = "windows")]
fn run_in_place_update() -> i32 {
    use std::path::PathBuf;
    use std::process::Command;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    // windows-sys 0.61 中 SYNCHRONIZE 定义在 Win32::Storage::FileSystem（0x00100000），
    // 这里直接本地定义，避免引入额外的 feature 与跨模块常量导入。
    const SYNCHRONIZE: u32 = 0x0010_0000;

    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|s| s.as_str()) != Some("--in-place-update") {
        return 1;
    }
    let (Some(new_exe), Some(target), Some(pid_str)) =
        (args.get(2), args.get(3), args.get(4))
    else {
        return 1;
    };
    let new_exe = PathBuf::from(new_exe);
    let target = PathBuf::from(target);
    let Ok(parent_pid) = pid_str.parse::<u32>() else { return 1 };

    // 1. 等待原进程完全退出（释放 target exe 文件锁）
    unsafe {
        let handle = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, parent_pid);
        if !handle.is_null() {
            WaitForSingleObject(handle, 0xFFFFFFFF); // INFINITE
            CloseHandle(handle);
        }
    }

    // 2. 准备 staging（此时 target 原样不动；固定名，单实例下无并发，copy 覆盖历史残留）
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("bili-live");
    let staging = target.with_file_name(format!(".{}.staging", stem));
    if let Err(e) = std::fs::copy(&new_exe, &staging) {
        eprintln!("[BILI-UPDATE] 复制新版本到同目录临时文件失败: {e}");
        let _ = Command::new(&target).spawn(); // 旧版本未被动过，直接重启
        return 6;
    }

    // 3. 旧版本重命名为不可执行备份（固定一份，每次更新覆盖上一次备份）
    //    用 .bak 而不是 .exe：旧版本没有单实例锁，留在同目录的旧 exe 被误双击就会与新版
    //    双进程共存并互相覆盖会话状态（B站 refresh_token 一次性轮换 → 全账号 -101）。
    let backup = target.with_file_name(format!("{}-旧版本.exe.bak", stem));
    if backup.exists() {
        let _ = std::fs::remove_file(&backup);
    }
    if let Err(e) = std::fs::rename(&target, &backup) {
        eprintln!("[BILI-UPDATE] 重命名旧版本失败: {e}");
        let _ = std::fs::remove_file(&staging);
        let _ = Command::new(&target).spawn(); // 尽力重启旧版本
        return 3;
    }

    // 4. 同目录 rename 原子替换为正式名（target 缺失窗口仅一个 rename 的时间）
    if let Err(e) = std::fs::rename(&staging, &target) {
        eprintln!("[BILI-UPDATE] 替换 exe 失败: {e}");
        let _ = std::fs::remove_file(&staging);
        // 恢复旧版本，避免用户"打不开应用"
        let _ = std::fs::rename(&backup, &target);
        let _ = Command::new(&target).spawn();
        return 4;
    }
    // 更新器自身正从缓存包运行，无法删除自身；新版本启动时在 setup 里删除同版本缓存包。

    // 5. 重启新版本（更新器退出后新版本继续运行）
    if let Err(e) = Command::new(&target).spawn() {
        eprintln!("[BILI-UPDATE] 重启失败: {e}");
        return 5;
    }

    0
}

/// Windows 单实例锁：同一 identifier 只允许一个进程存活。
/// 用命名互斥体（`Local\bili-live-single-instance-<identifier>`）判断是否已有实例：
/// 首实例持有互斥体继续启动；第二实例把已运行实例的主窗口拉到前台后立即退出。
/// 互斥体名称包含 identifier：生产包（含 tauri build --debug 产物）都是 `com.bili-live.app`
/// → 互相排斥；仅 `tauri dev` 运行时由 build.rs 注入 `com.bili-live.app.dev` → 与生产版可并存。
#[cfg(target_os = "windows")]
fn ensure_single_instance(identifier: &str) {
    use windows_sys::Win32::Foundation::{GetLastError, SetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW,
    };

    let to_wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };

    let name = format!("Local\\bili-live-single-instance-{}", identifier);
    let name_w = to_wide(&name);
    // SAFETY: 传入合法的以 NUL 结尾的宽字符串指针。句柄故意不关闭：进程存活期间持有互斥体，
    // 进程退出时由系统回收；显式置 LastError=0 后按 ERROR_ALREADY_EXISTS 判断是否已有实例。
    let handle = unsafe {
        SetLastError(0);
        CreateMutexW(std::ptr::null(), 0, name_w.as_ptr())
    };
    if handle.is_null() {
        // 创建互斥体失败（系统异常）时放行启动，不能因此让用户打不开应用
        return;
    }
    let already_running = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    if !already_running {
        return;
    }

    // 第二实例：把已运行实例的主窗口（窗口类名见 tauri.conf.json 的 windowClassname）拉前
    let class_w = to_wide("BguaMainWindow");
    unsafe {
        let hwnd = FindWindowW(class_w.as_ptr(), std::ptr::null());
        if !hwnd.is_null() {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            } else {
                ShowWindow(hwnd, SW_SHOW);
            }
            SetForegroundWindow(hwnd);
        }
    }
    std::process::exit(0);
}

#[cfg(not(target_os = "windows"))]
fn ensure_single_instance(_identifier: &str) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // ==================== Windows 原地替换更新器 ====================
    // 若以 --in-place-update 参数启动，说明是下载好的新版本包自身被旧进程拉起当更新器：
    // 等待旧进程退出 → 替换 exe → 重启。执行完直接退出，不启动 GUI、不闪窗口。
    #[cfg(target_os = "windows")]
    if std::env::args().any(|a| a == "--in-place-update") {
        let code = run_in_place_update();
        std::process::exit(code);
    }

    // ==================== 热更新插件初始化 ====================
    // tauri-plugin-hotswap：三平台通用的前端资源 OTA（CodePush 风格）。
    // 与 hot-update 不同：hotswap 在启动时用 Context::set_assets() 替换 embedded
    // asset provider，live_asset_dir 是运行时共享的 Arc<RwLock>，apply/activate 后
    // 立即切换，window.location.reload() 即加载新资源（无需重启进程，iOS 也可用）。
    // init() 必须最先调用：它消费原 context 并返回替换了 asset provider 的新 context，
    // 后续 Builder 必须用新 context run，WebView 才从 hotswap 服务资源。
    let context = tauri::generate_context!();

    // ==================== 单实例锁（Windows） ====================
    // 同一 identifier 只允许一个进程存活：重复双击、双击新下载的新旧 exe、开机自启+手动
    // 启动旧路径 exe 等场景下，第二个进程只把已有主窗口拉到前台后退出。
    // 生产包（含 tauri build --debug 产物）identifier = com.bili-live.app → 互相排斥；
    // 仅 `tauri dev` 运行时 build.rs 把 identifier 覆盖为 com.bili-live.app.dev
    //（互斥体与数据目录均与生产版隔离 → tauri dev 开发版 + 生产版可同时运行）。
    ensure_single_instance(context.config().identifier.as_str());

    // ==================== 修复：原生包升级时清理陈旧热更新缓存 ====================
    // 覆盖安装新原生包不会清空 AppData 里 hotswap 的旧 OTA bundle（base_dir/current 仍指向旧 seq），
    // 插件启动时 ota_dir 指向该旧目录 → 旧前端持续生效，出现"当前版本显示旧日期 + 误报热更新"。
    // 这里在插件 init 之前，用构建日期戳（build.rs 注入的 BILI_BUILD_DATE）检测原生包是否变化：
    // 变化则清空 hotswap 缓存目录 → 插件解析不到 current → 直接用新包内嵌前端。
    // 仅清缓存，不影响后续正常热更新（插件下次启动会重新按 manifest 判断下载）。
    // 目录计算必须与 tauri-plugin-hotswap 内部 resolve_base_dir 完全一致。
    //
    // 仅非 dev 模式（tauri build / release）执行：`tauri dev` 走 devUrl 本地开发服务器、
    // 数据目录已由 build.rs 覆盖为 com.bili-live.app.dev，本就不使用正式包的 hotswap 缓存，
    // 直接跳过即可（BILI_BUILD_DATE 在 dev 下是“今天”，也不应清正式包 OTA 缓存）。
    if !cfg!(dev) {
        const NATIVE_BUILD_DATE: &str = env!("BILI_BUILD_DATE");
        let hotswap_app_id = context.config().identifier.clone();
        let hotswap_base = {
            #[cfg(not(target_os = "android"))]
            {
                let base = dirs::data_dir().unwrap_or_else(|| std::path::PathBuf::from("."));
                base.join(&hotswap_app_id).join("hotswap")
            }
            #[cfg(target_os = "android")]
            {
                // Android 包名不允许含 '-'，tauri 生成工程时会替换为 '_'（与插件/Manifest 约定一致）
                let pkg = hotswap_app_id.replace('-', "_");
                std::path::PathBuf::from("/data/data").join(pkg).join("files/hotswap")
            }
        };
        if let Some(stamp) = hotswap_base.parent().map(|p| p.join(".native-build-date")) {
            let prev = std::fs::read_to_string(&stamp).ok();
            if prev.as_deref() != Some(NATIVE_BUILD_DATE) {
                eprintln!(
                    "[hotswap] 原生包日期 {:?} -> {}，清空陈旧热更新缓存: {}",
                    prev,
                    NATIVE_BUILD_DATE,
                    hotswap_base.display()
                );
                let _ = std::fs::remove_dir_all(&hotswap_base);
            }
            if let Some(dir) = stamp.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(&stamp, NATIVE_BUILD_DATE);
        }
    }

    let (hotswap, context) =
        tauri_plugin_hotswap::init(context).expect("failed to initialize hotswap plugin");

    // builder 仅在移动端因插件注册需要 mut；桌面端不加允许属性会产生 unused_mut 警告。
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        // 热更新插件（asset provider 替换已在 init() 完成，这里注册命令与状态）
        .plugin(hotswap)
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_pldownloader::init())
        // 分享插件：iOS 端 shareFile 用 UIActivityViewController 弹出分享面板，
        // 把 IPA 交给自签工具覆盖安装（opener 的 UIApplication.open 处理不了 IPA）。
        .plugin(tauri_plugin_sharekit::init());
    // iOS：注册 webview-insets 插件，把 WKWebView 的 contentInsetAdjustmentBehavior 设为 .never，
    // 关闭系统对 WebView 自动施加的安全区内边距，使 Web 内容真正铺满全屏（edge-to-edge），
    // 此时 env(safe-area-inset-*) 才返回真实值 —— 竖屏直播视频才能扩展到状态栏/Home 指示区，
    // 否则视频上下各露出一条黑边（本次顽固问题 #6 的根因）。
    #[cfg(mobile)]
    {
        builder = builder.plugin(tauri_plugin_ios_webview_insets::init());
    }
    // Android：注册 APK 安装插件（替换手写 JNI 的 install_apk）。
    // 自带 FileProvider + REQUEST_INSTALL_PACKAGES 权限（manifest 自动合并），
    // 提供 install / canInstall / requestInstallPermission 命令。
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(tauri_plugin_android_installer::init());
    }
    // Windows：注册开机自启动插件（写注册表 HKCU\...\Run，指向当前 exe 绝对路径，
    // 单文件免安装同样生效）。MacOSLauncher 参数仅 macOS 使用，Windows 忽略，直接传 None 即可。
    #[cfg(target_os = "windows")]
    {
        builder = builder.plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ));
    }

    builder
        // 启动时调整主窗口：
        // 宽度 = page-config.json 的 page_max_width（单一源头，TypeScript 也读同一文件）
        // 高度按 16:9 计算，但不超过可用区域（排除任务栏）高度的 90%。
        // 窗口初始隐藏，设置尺寸/位置后再 show()，避免先闪默认大小再变形。
        .setup(|app| {
            // Windows：开机自启动默认开启（首次启动写标志后 enable，之后尊重帮助页开关选择，
            // 不再每次启动强制覆盖用户手动关闭）。仅非 dev（tauri build / release）执行，
            // `tauri dev` 不碰注册表（避免把自启路径指向开发版 exe）。自启已开启时重新 enable 一次，
            // 把注册表路径刷新为当前 exe（原地替换 / exe 改名后旧路径失效，开机可能拉起旧版本双开）。
            #[cfg(all(target_os = "windows", not(dev)))]
            {
                use tauri_plugin_autostart::ManagerExt;
                if app.autolaunch().is_enabled().unwrap_or(false) {
                    let _ = app.autolaunch().enable();
                }
                if let Ok(cfg_dir) = app.path().app_config_dir() {
                    let flag = cfg_dir.join("autostart-initialized.flag");
                    if !flag.exists() {
                        let _ = app.autolaunch().enable();
                        let _ = std::fs::write(&flag, "1");
                    }
                }
            }
            // Windows 非 dev：更新器已完成替换，删除缓存里与当前版本同版本的更新包（已安装，不再需要）
            #[cfg(all(target_os = "windows", not(dev)))]
            if let Ok(cache_dir) = app.path().app_cache_dir() {
                let installed = update_cache_file_name(
                    Some(&app.package_info().version.to_string()),
                    "exe.download",
                );
                let _ = std::fs::remove_file(cache_dir.join("updates").join(installed));
            }
            // 注册本地展示（浏览器源）服务器状态（server.rs 的幂等启动 / 广播）
            app.manage(server::DisplayServerState::default());
            // 宠物帧中转状态（点歌机开关触发启动，幂等）
            app.manage(pet_relay::PetRelay::default());
            if let Some(window) = app.get_webview_window("main") {
                // 仅桌面端调整窗口尺寸/位置（页面最大宽度来自 page-config.json，单一源头）。
                // 移动端（iOS/Android）窗口天然全屏，绝不能 set_size/set_position：
                // iOS 上 set_size(600)+居中会把 WebView 向左偏移 (屏宽-600)/2，
                // 产生"左侧约 103px 触摸死区"（命中区不覆盖，渲染无错位）——见诊断记录。
                // 桌面端仅支持 Windows（不支持 macOS/Linux）。
                #[cfg(windows)]
                {
                    let page_max_width: f64 = {
                        let raw = include_str!("../../src/lib/page-config.json");
                        let v: serde_json::Value = serde_json::from_str(raw)
                            .unwrap_or(serde_json::json!({"page_max_width": 1000}));
                        v["page_max_width"].as_f64().unwrap_or(1000.0)
                    };
                    if let Some(monitor) = window.current_monitor().ok().flatten() {
                        let scale = monitor.scale_factor();
                        let wa = monitor.work_area();
                        // work_area 返回物理像素，转换为逻辑像素
                        let avail_w = wa.size.width as f64 / scale;
                        let avail_h = wa.size.height as f64 / scale;
                        let avail_x = wa.position.x as f64 / scale;
                        let avail_y = wa.position.y as f64 / scale;
                        // 宽度固定等于页面最大宽度（逻辑像素，内容刚好铺满窗口）
                        let w = page_max_width;
                        // 高度：按 16:9 计算，但不超过可用区域 90%
                        let h0 = w * 16.0 / 9.0;
                        let h = if h0 <= avail_h * 0.9 { h0 } else { avail_h * 0.9 };
                        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(w, h)));
                        // 相对可用区域居中（不遮挡任务栏）
                        let x = avail_x + ((avail_w - w) / 2.0).round();
                        let y = avail_y + ((avail_h - h) / 2.0).round();
                        let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
                    }
                    // 真实活动面板（桌面子 WebView）跟随主窗口缩放：窗口 resize 时动态重算
                    // 面板位置/尺寸，让活动页宽度始终与"模拟器页面"（min(窗口宽, 页面最大宽度) 居中）
                    // 保持一致，避免窗口放大缩小后活动页与模拟器页面错位。
                    let win = window.as_ref().window();
                    window.on_window_event(move |event| {
                        if let tauri::WindowEvent::Resized(size) = event {
                            let Ok(scale) = win.scale_factor() else {
                                return;
                            };
                            let w = size.width as f64 / scale;
                            let h = size.height as f64 / scale;
                            let tb = desktop_titlebar_h();
                            for wv in win.webviews() {
                                if wv.label() == REAL_ACTIVITY_PANEL_LABEL {
                                    // 黑抽页：宽度与模拟器页面一致（min(窗口宽, 页面最大宽度) 水平居中），
                                    // 高度铺满自定义窗口标题栏下方，避免页面内容漏出模拟器列宽
                                    let panel_w = if w < page_max_width { w } else { page_max_width };
                                    let _ = wv.set_position(tauri::LogicalPosition::new((w - panel_w) / 2.0, tb));
                                    let _ = wv.set_size(tauri::LogicalSize::new(panel_w, (h - tb).max(0.0)));
                                }
                            }
                        }
                    });
                }
                let _ = window.show();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            debug_acl,
            fetch_json,
            // 客户端会话状态 / 偏好（原子写 + 凭证单调合并，见 client_state.rs）
            client_state::client_state_get,
            client_state::client_state_set,
            client_state::client_prefs_get,
            client_state::client_prefs_set,
            open_real_activity_panel,
            close_real_activity_panel,
            pick_video_file,
            is_bililive_running,
            check_native_update,
            // 本地展示（浏览器源）服务器：启动/停止/广播（server.rs）
            server::start_display_server,
            server::stop_display_server,
            server::broadcast_display,
            // 安装 APK 由 tauri-plugin-android-installer 插件处理（不再注册自定义命令）。
            download_apk,
            download_ipa,
            download_exe,
            apply_in_place_update,
            restart_app,
            // 原始录屏（WSA 拉起 B 站 APP 监听礼物 → 自动录屏）
            start_wsa_recording,
            stop_wsa_recording,
            wsa_recording_status,
            start_raw_record,
            stop_raw_record,
            // 录屏环境初始化（WSA / adb / B 站 APP 检测与一键安装）
            wsa_setup_status,
            wsa_setup_install,
            wsa_setup_abort,
            // 统一下载目录（exe 同级「B瓜保存资源」）
            output_dir,
            open_output_folder,
            commit_output_file,
            // 活动素材下载目录（已统一到「B瓜保存资源」，保留旧命令）
            open_material_folder,
            commit_material_file,
            // 点歌机本地音乐控制桥（酷狗 / QQ音乐 / 网易云）
            music::music_state,
            music::music_play,
            music::music_skip,
            music::music_restart,
            music::music_probe,
            // 网易云桌面宠物帧中转（画布投影用）
            pet_relay::pet_relay_start,
        ])
        .run(context)
        .expect("error while running tauri application");
}