const BILIBILI_WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const BILIBILI_MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 13; SM-G9910 Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36 os/android model/SM-G9910 build/8870400 osVer/13 sdkInt/33 network/2 BiliApp/8870400 mobi_app/android";

const BILIBILI_WEB_HEADERS = {
  "User-Agent": BILIBILI_WEB_UA,
  Accept: "application/json, text/plain, */*",
  Referer: "https://www.bilibili.com/",
  Origin: "https://www.bilibili.com",
};

const BILIBILI_MOBILE_HEADERS = {
  "User-Agent": BILIBILI_MOBILE_UA,
  "Accept": "application/json, text/plain, */*",
  "Referer": "https://live.bilibili.com/",
  "Origin": "https://live.bilibili.com",
};

const BILIBILI_LIVE_HEADERS = {
  "User-Agent": BILIBILI_WEB_UA,
  "Accept": "application/json, text/plain, */*",
  "Referer": "https://live.bilibili.com/",
  "Origin": "https://live.bilibili.com",
};

type FetchJsonOptions = {
  url: string;
  cookie?: string;
  method?: "GET" | "POST";
  body?: string;
  /** 以 application/json 作为 body 的 Content-Type（默认 x-www-form-urlencoded） */
  json?: boolean;
  mobile?: boolean;
  live?: boolean;
};

export async function fetchBilibiliJson<T>({
  url,
  cookie,
  method = "GET",
  body,
  json = false,
  mobile = false,
  live = false,
}: FetchJsonOptions): Promise<T> {
  const headers = new Headers(
    mobile ? BILIBILI_MOBILE_HEADERS : live ? BILIBILI_LIVE_HEADERS : BILIBILI_WEB_HEADERS
  );
  if (cookie) {
    headers.set("Cookie", cookie);
  }
  if (body) {
    headers.set("Content-Type", json ? "application/json; charset=utf-8" : "application/x-www-form-urlencoded");
  }

  const response = await fetch(url, {
    method,
    headers,
    body,
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Bilibili request failed: ${response.status}`);
  }

  return (await response.json()) as T;
}

export function buildCookieHeader(cookies: string[]) {
  return cookies.filter(Boolean).join("; ");
}

let buvidCache: { value: string; ts: number } | null = null;
/** 进行中的 SPI 请求（并发调用共享一次请求） */
let buvidPromise: Promise<string> | null = null;
/** 最近一次获取失败的时刻：失败结果不缓存，冷却后自动重试 */
let buvidFailedAt = 0;
/** 成功获取的 buvid 有效期（buvid3 本身长期有效，这里仅定期刷新） */
const BUVID_TTL_MS = 6 * 60 * 60 * 1000;
/** 失败后的重试冷却，避免频繁打 SPI 接口 */
const BUVID_RETRY_MS = 60 * 1000;

async function requestBuvidCookie(): Promise<string> {
  try {
    const resp = await fetch("https://api.bilibili.com/x/frontend/finger/spi", {
      headers: BILIBILI_WEB_HEADERS,
      cache: "no-store",
    });
    if (!resp.ok) throw new Error(`SPI failed: ${resp.status}`);
    const data = await resp.json() as { code: number; data?: { b_3: string; b_4: string } };
    if (data.code === 0 && data.data?.b_3) {
      const cookie = `buvid3=${data.data.b_3};buvid4=${data.data.b_4 || ""}`;
      console.log("[buvid] 成功获取访客Cookie");
      return cookie;
    }
    throw new Error(`SPI code=${data.code}`);
  } catch (err) {
    console.warn("[buvid] 获取失败，将尝试直接访问首页获取:", err instanceof Error ? err.message : String(err));
    // Fallback: 访问首页从 Set-Cookie 获取
    try {
      const resp = await fetch("https://www.bilibili.com/", {
        headers: BILIBILI_WEB_HEADERS,
        cache: "no-store",
        redirect: "follow",
      });
      const cookies = resp.headers.getSetCookie?.() || [];
      const buvid3 = cookies.find(c => c.startsWith("buvid3="));
      if (buvid3) {
        return buvid3.split(";")[0];
      }
    } catch {}
    return "";
  }
}

/**
 * 获取 Bilibili 访客 buvid3 Cookie（用于通过 412/-352 反爬校验）
 * 通过 SPI 接口获取，无需登录。
 *
 * 注意：只缓存「成功」结果；失败时清空缓存并在冷却后重试。
 * 旧实现把首次调用的 Promise 永久缓存（失败即空串），一旦启动时 SPI 抖动，
 * 进程生命周期内所有 live 接口都会缺失 buvid3 → B站 持续返回 -352。
 */
export async function getBuvidCookie(): Promise<string> {
  const now = Date.now();
  if (buvidCache && now - buvidCache.ts < BUVID_TTL_MS) return buvidCache.value;
  if (buvidPromise) return buvidPromise;
  if (buvidFailedAt && now - buvidFailedAt < BUVID_RETRY_MS) {
    return buvidCache?.value ?? "";
  }

  buvidPromise = (async () => {
    try {
      const cookie = await requestBuvidCookie();
      if (cookie) {
        buvidCache = { value: cookie, ts: Date.now() };
        buvidFailedAt = 0;
        return cookie;
      }
      buvidFailedAt = Date.now();
      return buvidCache?.value ?? "";
    } finally {
      buvidPromise = null;
    }
  })();
  return buvidPromise;
}
