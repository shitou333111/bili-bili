/**
 * 监听账号凭证热更新接口。
 *
 * 背景：bao 监听跑在服务端，需要一份可用的 B站 Cookie；但续期（refresh_token 轮换）
 * 必须只在**客户端**做——两端各持一份 refresh_token 同时刷新会互相作废。
 * 因此约定：客户端续期成功后，把最新 Cookie POST 到这里，服务端只做"替换"。
 *
 * 特点：只写配置文件（原子写）并失效账号池缓存，**不触发监听重连**——
 * 已建立的 WS 用旧 token 保持连接，等下次自然重连时才读取新 Cookie，全程无断流。
 *
 * 客户端调用点：src/lib/bilibili/cookie-refresh-client.ts 续期成功后。
 */
import { NextResponse } from "next/server";
import { updateListenerAccountCookie } from "@/lib/bao/listener-credential";
import { recordCookieImport } from "@/lib/bao/credential-log";
import { ensureBaoService } from "@/lib/bao/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      mid?: number;
      cookie?: string;
    } | null;
    const mid = Number(body?.mid) || 0;
    const cookie = String(body?.cookie ?? "").trim();
    if (!mid || !cookie) {
      return NextResponse.json({ code: -1, message: "参数不完整" }, { status: 400 });
    }
    const updated = await updateListenerAccountCookie(mid, cookie);
    if (updated) {
      // 凭证生命周期留痕：这就是"续期/重新设置"的时间点，供统计账号有效期
      recordCookieImport(mid, cookie, "客户端上报最新 Cookie");
      // 新凭证到了：先清掉这个账号可能残留的"失效"标记，
      // 否则后面按池选号时会继续跳过它。
      const service = await ensureBaoService();
      service.clearAccountFailure(cookie);
      // 正在匿名监听时立即重建登录态连接（此刻没有登录数据可损失）；
      // 已登录时保持不动，避免无谓断流。
      if (service.health().anonymous) {
        service.restartWithLogin("收到客户端最新监听凭证，重建登录态");
      }
    }
    return NextResponse.json({
      code: 0,
      message: updated ? "监听账号凭证已更新" : "该账号不在监听列表或凭证未变化",
      data: { updated },
    });
  } catch (err) {
    // 凭证同步失败不能让客户端报错刷屏：返回明确原因，客户端忽略即可
    return NextResponse.json(
      { code: -1, message: err instanceof Error ? err.message : "同步失败" },
      { status: 500 },
    );
  }
}
