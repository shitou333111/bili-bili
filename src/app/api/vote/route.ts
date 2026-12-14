/**
 * GET /api/vote  — 拉取帮助页投票卡片配置 + 当前用户登录状态、已投选项与票数
 * POST /api/vote — 投票（仅登录用户；同一用户重复提交即改票）
 */
import { NextResponse } from "next/server";
import { readAdminConfig, normalizeVoteConfig } from "@/lib/admin-config";
import { getActiveSessionFromCookie, getSessionCookieName } from "@/lib/auth/session";
import { castVote, getVoteChoice, getVoteStats, type VoteChoice } from "@/lib/vote-store";
import { logInfo, logWarn } from "@/lib/server-log";

export const dynamic = "force-dynamic";

/**
 * 解析身份，逐级回退：
 * 1. cookie（Web 同源，登录时由 qr/poll 写入）；
 * 2. query 参数 _sid（cookie 缺失/失效时兜底）；
 * 3. query 参数 _mid（Tauri 客户端：扫码登录完全保存在本地、不经过服务器，
 *    本地 sid 服务器从未见过，跨源请求又不带 cookie——只能按客户端上报的 mid 识别，
 *    与 /api/user/report 的 Tauri 身份通道同一策略）。
 * 返回来源供日志诊断「已登录却提示登录」类问题。
 */
async function resolveSession(request: Request) {
  const url = new URL(request.url);
  const cookieHeader = request.headers.get("cookie") ?? "";
  const sidMatch = cookieHeader.match(new RegExp(`${getSessionCookieName()}=([^;]+)`));
  const cookieSid = sidMatch?.[1] ?? null;
  const querySid = url.searchParams.get("_sid") ?? null;
  let session = await getActiveSessionFromCookie(cookieSid);
  let source: "cookie" | "query" | "mid" | null = session ? "cookie" : null;
  if (!session && querySid && querySid !== cookieSid) {
    session = await getActiveSessionFromCookie(querySid);
    source = session ? "query" : null;
  }
  let mid = session?.mid ?? null;
  if (mid == null) {
    const midParam = Number(url.searchParams.get("_mid") ?? 0);
    if (Number.isSafeInteger(midParam) && midParam > 0) {
      mid = midParam;
      source = "mid";
    }
  }
  return { session, mid, cookieSid, querySid, source };
}

export async function GET(request: Request) {
  try {
    const config = await readAdminConfig();
    const vote = normalizeVoteConfig(config?.vote);
    const { mid, cookieSid, querySid, source } = await resolveSession(request);
    const myChoice = mid != null ? await getVoteChoice(mid) : null;
    const stats = await getVoteStats();
    logInfo("Vote", "读取投票状态", {
      hasCookieSid: !!cookieSid,
      hasQuerySid: !!querySid,
      source,
      loggedIn: mid != null,
      mid: mid ?? null,
      myChoice,
      ...stats,
    });
    return NextResponse.json({
      code: 0,
      data: {
        visible: vote.visible,
        enabled: vote.enabled,
        title: vote.title,
        description: vote.description,
        yesText: vote.yesText,
        noText: vote.noText,
        loggedIn: mid != null,
        myChoice,
        yesVotes: stats.yes,
        noVotes: stats.no,
      },
    });
  } catch (err) {
    return NextResponse.json({ code: -1, message: "读取投票配置失败" });
  }
}

export async function POST(request: Request) {
  try {
    const config = await readAdminConfig();
    const vote = normalizeVoteConfig(config?.vote);
    // 未显示 / 未开启的投票一律拒绝（防止绕过页面直接调接口）
    if (!vote.visible || !vote.enabled) {
      return NextResponse.json({ code: 403, message: "投票未开启" }, { status: 403 });
    }
    const { mid, cookieSid, querySid, source } = await resolveSession(request);
    if (mid == null) {
      logWarn("Vote", "投票被拒：未登录", {
        hasCookieSid: !!cookieSid,
        hasQuerySid: !!querySid,
        source,
      });
      return NextResponse.json({ code: 401, message: "登录后才能参与投票" }, { status: 401 });
    }
    const body = await request.json().catch(() => null);
    const choice = (body as { choice?: unknown } | null)?.choice;
    if (choice !== "yes" && choice !== "no") {
      return NextResponse.json({ code: 400, message: "无效的投票选项" }, { status: 400 });
    }
    await castVote(mid, choice as VoteChoice);
    const stats = await getVoteStats();
    logInfo("Vote", "收到投票", { mid, choice, source, ...stats });
    return NextResponse.json({
      code: 0,
      data: { myChoice: choice, yesVotes: stats.yes, noVotes: stats.no },
    });
  } catch (err) {
    return NextResponse.json({ code: -1, message: "投票失败" }, { status: 500 });
  }
}
