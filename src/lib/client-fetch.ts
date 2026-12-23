/**
 * 统一数据请求分发层
 *
 * 前端所有数据请求统一走 dataFetch(path, init)：
 * - Web 模式：转发到 Next.js 服务器路由（/api/...）
 * - Tauri 模式：解析 path 分发到对应的本地客户端模块（直连 B站 API + 本地文件）
 *
 * 未处理的路径（admin、图片代理等辅助接口）在 Tauri 下回退到服务器。
 * 返回对象与原生 fetch 的 Response 兼容（支持 .json()），调用方无需改动。
 */

import { getPlatform } from "./platform";
import type { Platform } from "./platform/types";
import { serverApiUrl } from "./server-api";
import { clientError, clientLog } from "./client-log";

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function parseBody(init?: RequestInit): Record<string, unknown> | null {
  if (!init?.body) return null;
  if (typeof init.body === "string") {
    try {
      return JSON.parse(init.body);
    } catch {
      return null;
    }
  }
  return null;
}

/** 解析盲盒统计筛选参数（ruid_<id>、dateRange_<id>） */
function buildBlindBoxFilters(query: URLSearchParams): Record<number, { ruid: number | null; dateRange: string }> {
  const filters: Record<number, { ruid: number | null; dateRange: string }> = {};
  const ids = new Set<number>();
  for (const key of query.keys()) {
    const ruidMatch = key.match(/^ruid_(\d+)$/);
    const dateMatch = key.match(/^dateRange_(\d+)$/);
    if (ruidMatch) ids.add(Number(ruidMatch[1]));
    if (dateMatch) ids.add(Number(dateMatch[1]));
  }
  for (const id of ids) {
    const ruidRaw = query.get(`ruid_${id}`);
    filters[id] = {
      ruid: ruidRaw && ruidRaw !== "all" ? Number(ruidRaw) : null,
      dateRange: query.get(`dateRange_${id}`) ?? "all",
    };
  }
  return filters;
}

/** 数据获取进度回调（消费/收益记录拉取时按月份或页数上报） */
export type FetchProgress = {
  /** 兜底文案：结构化字段无法拼出进度时才会展示（如"正在获取主播收益..."） */
  text?: string;
  ratio?: number;
  current?: number;
  total?: number;
  /** 来自"主播收益"拉取的显式标记（见 anchor-gifts-client 的 FetchProgressHandler） */
  anchorGift?: boolean;
  /** 消费记录：已请求页数（该阶段没有百分比，只展示页数/条数） */
  page?: number;
  /** 收益记录：当前月份的总页数 */
  pages?: number;
  /** 收益记录：当前月份（YYYY-MM），用于标题栏的紧凑进度文案 */
  month?: string;
  /** 收益记录：剩余耗时短文案（如「剩25分钟」），无可靠估算时为空 */
  remain?: string;
  /** 收益记录：首次全量探测阶段（此时进度未知，没有百分比） */
  probe?: boolean;
};

async function dispatchNativeInner(
  platform: Platform,
  path: string,
  init?: RequestInit,
  onProgress?: (p: FetchProgress) => void,
): Promise<Response> {
  const [pathname, queryString] = path.split("?");
  const query = new URLSearchParams(queryString ?? "");
  const method = (init?.method ?? "GET").toUpperCase();

  switch (pathname) {
    case "/api/auth/accounts": {
      if (method === "DELETE") {
        const { clientRemoveAccount } = await import("./auth/client-auth");
        return jsonResponse(await clientRemoveAccount(platform, query.get("sid") ?? ""));
      }
      const { clientGetAccounts } = await import("./auth/client-auth");
      return jsonResponse(await clientGetAccounts(platform));
    }
    case "/api/auth/status": {
      const { clientGetStatus } = await import("./auth/client-auth");
      return jsonResponse(await clientGetStatus(platform));
    }
    case "/api/auth/switch": {
      const { clientSwitch } = await import("./auth/client-auth");
      const body = parseBody(init);
      return jsonResponse(await clientSwitch(platform, String(body?.sid ?? "")));
    }
    case "/api/auth/logout": {
      const { clientLogout } = await import("./auth/client-auth");
      await clientLogout(platform);
      return jsonResponse({ code: 0 });
    }
    case "/api/revenue/pay-record": {
      if (query.get("fast") === "1") {
        const { fetchCachedPayRecords } = await import("./pay-record-client");
        return jsonResponse(await fetchCachedPayRecords(platform));
      }
      const { fetchPayRecords } = await import("./pay-record-client");
      return jsonResponse(await fetchPayRecords(platform, query.get("refresh") === "true", onProgress));
    }
    case "/api/anchor/gifts": {
      const { fetchAnchorGifts } = await import("./anchor-gifts-client");
      const refresh = query.get("refresh") === "true";
      const dateRange = query.get("dateRange") ?? "all";
      const fan = query.get("fan") ?? "";
      // probe=true：扫码登录触发的全量探测（仅登录后首次加载会带上）
      const probe = query.get("probe") === "true";
      // 数据拉取与页面展示完全解耦：只有用户手动刷新（refresh=true）或扫码登录探测（probe=true）
      // 才触发 B站 拉取；其余场景（打开/切换页面、切换时间段/粉丝，包括"全部"）一律仅基于
      // 本地记录重新统计，不拉 B站。本地数据的最新由冷启动增量更新/手动刷新保障。
      const fast = query.get("fast") === "1" || (!refresh && !probe);
      // mid：黑白榜上传时显式指定要读取的账号（仅 fast 本地只读路径生效），
      // 避免多账号切换过程中把当前账号的统计写到另一个账号名下。
      const mid = Number(query.get("mid") ?? "") || undefined;
      return jsonResponse(await fetchAnchorGifts(platform, { refresh, dateRange, fan, probe, fast, onProgress, mid }));
    }
    case "/api/anchor/gift-replay": {
      const { fetchGiftReplay } = await import("./gift-replay-client");
      return jsonResponse(await fetchGiftReplay(platform, query.get("action") ?? "list", query));
    }
    case "/api/stats/synthesis": {
      const { fetchSynthesisStats } = await import("./stats-client");
      return jsonResponse(await fetchSynthesisStats(platform));
    }
    case "/api/stats/other": {
      const { fetchOtherStats } = await import("./stats-client");
      return jsonResponse(await fetchOtherStats(platform));
    }
    case "/api/stats/blind-box": {
      const { fetchBlindBoxStats } = await import("./stats-client");
      return jsonResponse(await fetchBlindBoxStats(platform, buildBlindBoxFilters(query)));
    }
    case "/api/tools/fans": {
      const { fetchFans } = await import("./tools-client");
      const pn = Number(query.get("pn") ?? "1");
      const ps = Number(query.get("ps") ?? "50");
      return jsonResponse(await fetchFans(platform, pn, ps));
    }
    case "/api/tools/followings": {
      const { fetchFollowings } = await import("./tools-client");
      const pn = Number(query.get("pn") ?? "1");
      const ps = Number(query.get("ps") ?? "50");
      const order = query.get("order") === "attention" ? "attention" : "recent";
      return jsonResponse(await fetchFollowings(platform, pn, ps, order));
    }
    case "/api/tools/unfollow": {
      const { unfollowUsers } = await import("./tools-client");
      return jsonResponse(await unfollowUsers(platform, (parseBody(init) as { fids: number[] }) ?? { fids: [] }));
    }
    case "/api/tools/medals": {
      const { fetchMedals } = await import("./tools-client");
      const page = Number(query.get("page") ?? "1");
      return jsonResponse(await fetchMedals(platform, page));
    }
    case "/api/tools/user-info": {
      const { fetchUserInfo } = await import("./tools-client");
      const uids = (query.get("uids") ?? "").split(",").filter(Boolean).map(Number);
      const refresh = query.get("refresh") === "1";
      return jsonResponse(await fetchUserInfo(platform, uids, refresh));
    }
    case "/api/tools/remove-fan": {
      const { removeFan } = await import("./tools-client");
      return jsonResponse(await removeFan(platform, (parseBody(init) as { fids: number[] }) ?? { fids: [] }));
    }
    case "/api/tools/delete-medal": {
      const { deleteMedal } = await import("./tools-client");
      return jsonResponse(await deleteMedal(platform, (parseBody(init) as { medal_id: number }) ?? {}));
    }
    case "/api/tools/year-vip-bcoin": {
      const action = query.get("action");
      if (action === "exchange") {
        const { exchangeYearVipBCoin } = await import("./tools-client");
        return jsonResponse(await exchangeYearVipBCoin(platform));
      }
      if (action === "claim") {
        const { claimYearVipBCoin } = await import("./tools-client");
        return jsonResponse(await claimYearVipBCoin(platform));
      }
      const { statusYearVipBCoin } = await import("./tools-client");
      return jsonResponse(await statusYearVipBCoin(platform));
    }
    case "/api/user-data/write": {
      // 本地写入用户数据文件（如 received-anchors-list.json）
      const body = parseBody(init) as { type?: string; data?: unknown } | null;
      if (body?.type) {
        const state = await platform.getSessionState();
        const session = state.sessions.find((s) => s.sid === state.currentSid);
        if (session && body.data !== undefined) {
          const dir = `${await platform.getDataDir()}/uid_${session.mid}`;
          const fileMap: Record<string, string> = {
            "received-anchors-list": "received-anchors-list.json",
          };
          const fileName = fileMap[body.type];
          if (fileName) {
            await platform.mkdir(dir);
            await platform.writeFile(`${dir}/${fileName}`, JSON.stringify(body.data, null, 2));
          }
        }
      }
      return jsonResponse({ code: 0 });
    }
    // ===== 自动抢天选福袋 =====
    case "/api/lottery/check": {
      const { checkLotteryNative } = await import("./lottery-client");
      const body = parseBody(init) as { room_id?: number } | null;
      const roomId = Number(body?.room_id ?? 0);
      if (!roomId) return jsonResponse({ code: -1, message: "缺少 room_id" });
      const anchor = await checkLotteryNative(platform, roomId);
      return jsonResponse({ code: 0, data: { anchor } });
    }
    case "/api/lottery/join": {
      const { joinLotteryNative } = await import("./lottery-client");
      const body = parseBody(init) as { id?: number; room_id?: number } | null;
      return jsonResponse(await joinLotteryNative(platform, Number(body?.id ?? 0), Number(body?.room_id ?? 0)));
    }
    case "/api/lottery/enter-room": {
      const { enterRoomNative } = await import("./lottery-client");
      const body = parseBody(init) as { room_id?: number } | null;
      return jsonResponse(await enterRoomNative(platform, Number(body?.room_id ?? 0)));
    }
    default:
      // 未客户端化的辅助路径回退到服务器（带超时，避免服务器不可达时长时间挂起）
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      try {
        const res = await fetch(serverApiUrl(path), { cache: "no-store", signal: ctrl.signal, ...init });
        return res;
      } catch {
        return jsonResponse({ code: -1, message: "服务器不可达，请检查网络或服务器状态" });
      } finally {
        clearTimeout(timer);
      }
  }
}

/**
 * 本地请求日志包装：桌面端整条数据链路都在客户端执行，服务端日志看不到，
 * 这里把每次本地请求的开始/耗时/异常上报到服务端日志文件，
 * 排查「重建数据后到底有没有发起拉取、卡在哪一步」时有据可查。
 */
async function dispatchNative(
  platform: Platform,
  path: string,
  init?: RequestInit,
  onProgress?: (p: FetchProgress) => void,
): Promise<Response> {
  const startedAt = Date.now();
  const pathname = path.split("?")[0];
  clientLog("Native", `请求开始 ${pathname}`, { path });
  try {
    const res = await dispatchNativeInner(platform, path, init, onProgress);
    clientLog("Native", `请求结束 ${pathname}`, { ms: Date.now() - startedAt });
    return res;
  } catch (err) {
    clientError("Native", `请求异常 ${pathname}`, err, { ms: Date.now() - startedAt });
    throw err;
  }
}

/** 统一数据请求：Web 走服务器，Tauri 走本地客户端 */
export async function dataFetch(
  path: string,
  init?: RequestInit,
  onProgress?: (p: FetchProgress) => void,
): Promise<Response> {
  const platform = await getPlatform();
  if (!platform.isNative) {
    const [pathname, queryString] = path.split("?");
    const query = new URLSearchParams(queryString ?? "");
    // 打 B站 的全量/增量拉取是分钟级长任务：Next.js 路由要等整个拉取完成后才返回响应头，
    // 通用 6 秒超时会把客户端请求掐断（服务端仍会继续跑完并落盘，但首次响应已丢失），
    // 表现为"重建/首次初始化获取完数据后界面仍显示 0，需再点一次绿色刷新按钮才正常"。
    // 对此类长任务放宽到 30 分钟（5 万条消费记录 ≈ 1000 页 × 1s ≈ 17 分钟），其余请求保持 6 秒快速失败。
    const isLongPull =
      (pathname === "/api/revenue/pay-record" && query.get("fast") !== "1") ||
      (pathname === "/api/anchor/gifts" && (query.get("probe") === "true" || query.get("refresh") === "true")) ||
      pathname === "/api/tools/unfollow";
    const ctrl = new AbortController();
    // 批量取关可能一次处理数千个关注（每个间隔 500ms），放宽到 2 小时避免请求被提前中止
    const timeoutMs = pathname === "/api/tools/unfollow" ? 2 * 60 * 60 * 1000 : isLongPull ? 30 * 60 * 1000 : 6000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    // WEB 端长任务没有原生进度回调：服务端把每页进度写进内存表（pay-record-progress），
    // 这里生成 ticket 随主请求带上，并每秒轮询进度接口转发给调用方，
    // 使 WEB 端的进度文案/进度条与 Tauri 端完全一致。
    const ticket = isLongPull && onProgress
      ? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
      : "";
    const requestUrl = ticket
      ? serverApiUrl(`${path}${path.includes("?") ? "&" : "?"}_t=${ticket}`)
      : serverApiUrl(path);
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    if (ticket && onProgress) {
      const report = onProgress;
      pollTimer = setInterval(async () => {
        try {
          const res = await fetch(
            serverApiUrl(`/api/revenue/pay-record/progress?t=${ticket}`),
            { cache: "no-store" },
          );
          const data = await res.json();
          if (data?.data) report(data.data);
        } catch {
          // 轮询失败静默忽略：进度是锦上添花，不能影响主请求
        }
      }, 1000);
    }
    try {
      return await fetch(requestUrl, { cache: "no-store", signal: ctrl.signal, ...init });
    } catch {
      return jsonResponse({ code: -1, message: "服务器不可达，请检查网络或服务器状态" });
    } finally {
      clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
    }
  }
  return dispatchNative(platform, path, init, onProgress);
}

/** 统一数据 POST 请求 */
export async function dataPost(path: string, body?: unknown): Promise<Response> {
  return dataFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}
