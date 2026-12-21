import { NextResponse } from "next/server";
import { getActiveSessionFromCookie, getSessionCookieName } from "@/lib/auth/session";
import { ensureValidCredential } from "@/lib/bilibili/cookie-refresh";
import { fetchRealPayRecordSnapshot } from "@/lib/bilibili/app";
import { readPayRecords, readAllPayRecords, readPayHistory, savePayRecords, getMaxId, type RawGiftRecord } from "@/lib/user-data";
import { combineHistoryWithOnline } from "@/lib/pay-history";
import { ensureBuiltInGiftMapServer } from "@/lib/gift-id-map-server";
import { isOffline } from "@/lib/offline";
import { reportPayRecordProgress, clearPayRecordProgress } from "@/lib/pay-record-progress";
import { logInfo, logWarn, logError } from "@/lib/server-log";
import type { ApiResponse } from "@/lib/bilibili/types";

export const dynamic = "force-dynamic";

/** 由本地缓存记录构建快照（纯本地聚合，不发 B站请求） */
async function buildCachedSnapshot(records: RawGiftRecord[]) {
  const allRecords = records.map(r => ({
    ...r,
    totalCoins: Number((r.pay_coin || r.coin).replace(/,/g, "")) || 0,
    giftNameKey: r.gift_name,
  }));
  const giftCatalog = Array.from(
    allRecords.reduce((map, record) => {
      const key = `${record.gift_id}_${record.gift_name}`;
      if (!map.has(key)) {
        map.set(key, {
          giftName: record.gift_name,
          giftImg: record.gift_img,
          giftId: record.gift_id,
          latestTimestamp: record.timestamp,
        });
      }
      return map;
    }, new Map<string, { giftName: string; giftImg: string; giftId: number; latestTimestamp: number }>()).values(),
  );
  const totalCoins = allRecords.reduce((sum, r) => sum + r.totalCoins, 0);
  return {
    source: "real" as const,
    month: new Date().toISOString().slice(0, 7).replace("-", ""),
    nextId: allRecords.length > 0 ? allRecords[allRecords.length - 1].id : 0,
    totalRecords: allRecords.length,
    totalCoins,
    giftCatalog,
    records: allRecords,
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const cookieHeader = request.headers.get("cookie") ?? "";
  let sidMatch = cookieHeader.match(new RegExp(`${getSessionCookieName()}=([^;]+)`));
  let sid = sidMatch?.[1] ?? null;
  // fallback: query 参数 _sid（Tauri WebView 可能不发送 cookie）
  if (!sid) {
    sid = url.searchParams.get("_sid") ?? null;
  }
  const session = await getActiveSessionFromCookie(sid);
  const requestStart = Date.now();
  const progressTicketEarly = url.searchParams.get("_t") ?? "";
  logInfo("PayRecord", "收到消费记录请求", {
    mid: session?.mid ?? null,
    fast: url.searchParams.get("fast") === "1",
    offline: isOffline(url),
    ticket: progressTicketEarly,
  });

  if (!session) {
    // 无会话：前端应已拦截跳转登录页，此处兜底返回 needs-relogin
    logWarn("PayRecord", "无会话，返回 needs-relogin", { ticket: progressTicketEarly });
    return NextResponse.json<ApiResponse<null>>(
      { code: 0, message: "needs-relogin", data: null },
      { status: 200 },
    );
  }

  // 快速模式（本地优先）：只读本地缓存，跳过 B站校验与拉取，立即返回。
  // 客户端先显示本地数据，随后再后台调用普通模式同步 B站。
  if (url.searchParams.get("fast") === "1") {
    ensureBuiltInGiftMapServer();
    const cachedRecords = await readAllPayRecords(session.mid, session.uname);
    const result = await buildCachedSnapshot(cachedRecords);
    return NextResponse.json<ApiResponse<typeof result>>(
      { code: 0, message: cachedRecords.length > 0 ? "cached snapshot" : "empty cached", data: result },
      { status: 200 },
    );
  }

  // 离线模式：跳过 B 站校验与抓取，直接返回本地缓存的上次更新数据
  if (isOffline(url)) {
    ensureBuiltInGiftMapServer();
    const cachedRecords = await readAllPayRecords(session.mid, session.uname);
    if (cachedRecords.length > 0) {
      const result = await buildCachedSnapshot(cachedRecords);
      return NextResponse.json<ApiResponse<typeof result>>(
        { code: 0, message: "cached snapshot", data: result },
        { status: 200 },
      );
    }
  }

  // 验证 B站凭证，失效则尝试刷新，刷新失败则要求重新登录
  const credentialResult = await ensureValidCredential(session);
  if (!credentialResult.valid) {
    logWarn("PayRecord", "B站凭证失效且刷新失败，需要重新登录", { mid: session.mid });
    return NextResponse.json<ApiResponse<null>>(
      { code: 0, message: "needs-relogin", data: null },
      { status: 200 },
    );
  }

  // 使用验证后的 session（可能已刷新凭证）
  const validSession = credentialResult.session;

  logInfo("PayRecord", "开始拉取B站最新数据", {
    mid: validSession.mid,
    uname: validSession.uname,
    ticket: progressTicketEarly,
  });

  // WEB 端进度通道：前端带 _t=<ticket>，本路由把每页进度写入服务器内存，
  // 前端轮询 /api/revenue/pay-record/progress 读取（Tauri 端不走这里，直接本地回调）。
  const progressTicket = url.searchParams.get("_t") ?? "";

  try {
    // 读取已有记录，获取最大id
    const existingRecords = await readPayRecords(validSession.mid, validSession.uname);
    const existingMaxId = getMaxId(existingRecords);
    logInfo("PayRecord", "读取本地已有记录", { count: existingRecords.length, maxId: existingMaxId });

    // 回溯窗口：活动退款（标记"已退回"）在原时期记录上原地修改，不是新增。
    // 因此增量时先按原方案确定"上次更新点"（本地最大 id 记录），再在更新点基础上额外向前回溯 1 周，
    // 重新拉取该窗口内记录并覆盖旧记录。
    const RETROSPECT_SECONDS = 7 * 24 * 3600; // 1 周
    // 上次更新点 = 本地最大 id 记录的时间戳（B站记录 id 单调递减，最大 id 即本地最新记录）
    const updatePointTimestamp = (existingMaxId > 0
      ? existingRecords.find((r) => r.id === existingMaxId)?.timestamp
      : undefined) ?? 0;
    const cutoffTimestamp = updatePointTimestamp > 0 ? updatePointTimestamp - RETROSPECT_SECONDS : 0;

    // 从B站获取新数据（增量 + 回溯窗口，按时间窗口停止翻页）
    const fetchStart = Date.now();
    logInfo("PayRecord", "开始翻页拉取（增量+回溯）", { cutoffTimestamp, updatePointTimestamp });
    const snapshot = await fetchRealPayRecordSnapshot(
      validSession,
      undefined,
      cutoffTimestamp,
      (p) => reportPayRecordProgress(progressTicket, p),
    );
    logInfo("PayRecord", "翻页拉取完成", {
      newRecords: snapshot.records.length,
      month: snapshot.month,
      fetchMs: Date.now() - fetchStart,
    });

    // 合并：新记录在前，已有记录在后
    const newRecords = snapshot.records as unknown as RawGiftRecord[];
    const mergedRecords = existingMaxId > 0
      ? [...newRecords, ...existingRecords]
      : newRecords;
    
    // 去重（按id）
    const seenIds = new Set<number>();
    const dedupedRecords = mergedRecords.filter(r => {
      if (seenIds.has(r.id)) return false;
      seenIds.add(r.id);
      return true;
    });

    // 保存合并后的记录（只写在线记录，历史 Excel 记录单独存放，互不干扰）
    await savePayRecords(validSession.mid, validSession.uname, dedupedRecords);
    logInfo("PayRecord", "合并保存完成", {
      added: newRecords.length,
      total: dedupedRecords.length,
      elapsedMs: Date.now() - requestStart,
    });

    // 展示/统计使用在线记录 + 历史 Excel 记录（历史只取 1 年之前部分）
    ensureBuiltInGiftMapServer();
    const history = await readPayHistory(validSession.mid, validSession.uname);
    const combinedRecords = combineHistoryWithOnline(dedupedRecords, history.records) as unknown as RawGiftRecord[];

    // 构建返回的snapshot（使用合并后的全部记录）
    const allRecords = combinedRecords.map(r => ({
      ...r,
      totalCoins: Number((r.pay_coin || r.coin).replace(/,/g, "")) || 0,
      giftNameKey: r.gift_name,
    }));

    // giftCatalog: 按 gift_id + gift_name 去重（同一gift_id可能有不同礼物）
    const giftCatalog = Array.from(
      allRecords.reduce((map, record) => {
        const key = `${record.gift_id}_${record.gift_name}`;
        if (!map.has(key)) {
          map.set(key, {
            giftName: record.gift_name,
            giftImg: record.gift_img,
            giftId: record.gift_id,
            latestTimestamp: record.timestamp,
          });
        }
        return map;
      }, new Map<string, { giftName: string; giftImg: string; giftId: number; latestTimestamp: number }>()).values(),
    );

    // 礼物图标由 gift-catalog 从 B站 giftConfig API 获取，无需再保存到 gift-db

    const totalCoins = allRecords.reduce((sum, r) => sum + r.totalCoins, 0);

    const result = {
      source: "real" as const,
      month: snapshot.month,
      nextId: allRecords.length > 0 ? allRecords[allRecords.length - 1].id : 0,
      totalRecords: allRecords.length,
      totalCoins,
      giftCatalog,
      records: allRecords,
    };

    return NextResponse.json<ApiResponse<typeof result>>(
      { code: 0, message: "real snapshot", data: result },
      { status: 200 },
    );
  } catch (err) {
    logError("PayRecord", "获取数据失败", err, {
      mid: validSession.mid,
      ticket: progressTicket,
      elapsedMs: Date.now() - requestStart,
    });
    // 降级：尝试返回已有数据
    try {
      ensureBuiltInGiftMapServer();
      const existingRecords = await readAllPayRecords(validSession.mid, validSession.uname);
      if (existingRecords.length > 0) {
        const allRecords = existingRecords.map(r => ({
          ...r,
          totalCoins: Number((r.pay_coin || r.coin).replace(/,/g, "")) || 0,
          giftNameKey: r.gift_name,
        }));
        const giftCatalog = Array.from(
          allRecords.reduce((map, record) => {
            const key = `${record.gift_id}_${record.gift_name}`;
            if (!map.has(key)) {
              map.set(key, {
                giftName: record.gift_name,
                giftImg: record.gift_img,
                giftId: record.gift_id,
                latestTimestamp: record.timestamp,
              });
            }
            return map;
          }, new Map<string, { giftName: string; giftImg: string; giftId: number; latestTimestamp: number }>()).values(),
        );
        const totalCoins = allRecords.reduce((sum, r) => sum + r.totalCoins, 0);
        const result = {
          source: "real" as const,
          month: new Date().toISOString().slice(0, 7).replace("-", ""),
          nextId: allRecords.length > 0 ? allRecords[allRecords.length - 1].id : 0,
          totalRecords: allRecords.length,
          totalCoins,
          giftCatalog,
          records: allRecords,
        };
        return NextResponse.json<ApiResponse<typeof result>>(
          { code: 0, message: "cached snapshot", data: result },
          { status: 200 },
        );
      }
      logWarn("PayRecord", "拉取失败且本地无缓存可降级", { mid: validSession.mid });
    } catch (degradeErr) {
      logError("PayRecord", "降级读取本地缓存也失败", degradeErr, { mid: validSession.mid });
    }

    // 无缓存可降级：这不是凭证问题（凭证已在上面校验过），不能回 needs-relogin 把用户踢下线，
    // 返回 -1 让前端保留现状（大账号拉取偶发失败时还会自动重试）
    logWarn("PayRecord", "最终返回 code=-1（前端保留现状）", {
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json<ApiResponse<null>>(
      { code: -1, message: err instanceof Error ? err.message : "获取消费记录失败", data: null },
      { status: 200 },
    );
  } finally {
    // 无论成功/失败都清理进度条目，避免异常路径下残留
    clearPayRecordProgress(progressTicket);
  }
}