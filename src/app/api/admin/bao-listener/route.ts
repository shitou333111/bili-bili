import { NextResponse } from "next/server";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { ensureBaoService } from "@/lib/bao/service";
import {
  addListenerBackup,
  clearListenerAccounts,
  getListenerAccountConfigView,
  removeListenerBackup,
  setListenerPrimary,
} from "@/lib/bao/accounts";
import { baoMonitor } from "@/lib/bao/monitor";
import { loadBaoStartDate, setBaoStartDate } from "@/lib/bao/settings";
import { synthStore } from "@/lib/synth/store";
import type { BaoListenerAdminSnapshot } from "@/lib/bao/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function snapshot(): Promise<BaoListenerAdminSnapshot> {
  const service = await ensureBaoService();
  return {
    config: await getListenerAccountConfigView(),
    health: service.health(),
    monitor: await baoMonitor.snapshot(),
    startDate: await loadBaoStartDate(),
  };
}

/** 管理后台：读取 bao 监听账号配置 / 连接状态 / 异常时间段 */
export async function GET(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  return NextResponse.json({ code: 0, data: await snapshot() });
}

type Body = {
  action?: "setPrimary" | "addBackup" | "removeBackup" | "clear" | "reconnect" | "setStartDate";
  cookie?: string;
  source?: "session" | "tv";
  id?: string;
  /** 榜单起始日期：YYYY-MM-DD；空字符串表示清除 */
  date?: string;
};

/** 管理后台：设置监听主账号 / 备用账号、清空、立即按新账号重连 */
export async function POST(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ code: -1, message: "请求体格式错误" }, { status: 400 });
  }

  const source = body.source === "tv" ? "tv" : "session";
  let result: { ok: boolean; message: string };
  switch (body.action) {
    case "setPrimary":
      result = await setListenerPrimary(body.cookie ?? "", source);
      break;
    case "addBackup":
      result = await addListenerBackup(body.cookie ?? "", source);
      break;
    case "removeBackup":
      result = await removeListenerBackup(String(body.id ?? ""));
      break;
    case "clear":
      result = await clearListenerAccounts();
      break;
    case "setStartDate": {
      const result = await setBaoStartDate(body.date ?? null);
      if (result.ok) {
        // 通知 castle / synth 两个榜单页立即重拉，无需等下一轮轮询
        const service = await ensureBaoService();
        service.refresh();
        synthStore.refresh();
      }
      return NextResponse.json({
        code: result.ok ? 0 : -1,
        message: result.message,
        data: await snapshot(),
      });
    }
    case "reconnect": {
      const service = await ensureBaoService();
      const ok = service.restartWithLogin("后台手动触发登录态重连");
      result = { ok, message: ok ? "已触发登录态重连" : "监听服务未开启" };
      break;
    }
    default:
      return NextResponse.json({ code: -1, message: "未知操作" }, { status: 400 });
  }

  if (!result.ok) {
    return NextResponse.json({ code: -1, message: result.message });
  }
  if (body.action !== "reconnect") {
    // 账号变更立即生效：放弃旧连接，按新账号池重建
    const service = await ensureBaoService();
    service.restartWithLogin(`后台更新监听账号：${result.message}`);
  }
  return NextResponse.json({
    code: 0,
    message: result.message,
    data: await snapshot(),
  });
}
