import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { recordCookieImport } from "@/lib/bao/credential-log";
import { ensureBaoService } from "@/lib/bao/service";
import {
  addListenerBackup,
  clearListenerAccounts,
  getListenerAccountConfigView,
  removeListenerBackup,
  setListenerPrimary,
} from "@/lib/bao/accounts";
import { baoMonitor } from "@/lib/bao/monitor";
import {
  addNotifyKey,
  getNotifyStatus,
  removeNotifyKey,
  sendTestNotify,
  setNotifyConfig,
} from "@/lib/bao/notify";
import { loadBaoBlocklist, loadBaoStartDate, setBaoBlockUid, setBaoStartDate } from "@/lib/bao/settings";
import { shanghaiDate } from "@/lib/bao/store";
import { getUserInfoByUid } from "@/lib/bilibili/gift-api";
import { fetchRoomInfoByUid } from "@/lib/bili-room";
import { synthStore } from "@/lib/synth/store";
import { getSynthTargets } from "@/lib/synth/targets";
import type { BaoCastleRecord, BaoListenerAdminSnapshot, BaoManualRecordInput } from "@/lib/bao/types";
import type { SynthGiftRecord } from "@/lib/synth/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function hashId(parts: string): string {
  return createHash("sha1").update(parts).digest("hex");
}

function toPositiveInt(value: unknown): number | undefined {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** 北京时间日期 + 时间 → 毫秒时间戳；格式不合法返回 null */
function parseBeijingTime(date: string, time: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(time)) return null;
  const normalized = time.length === 5 ? `${time}:00` : time;
  const ts = Date.parse(`${date}T${normalized}+08:00`);
  return Number.isFinite(ts) ? ts : null;
}

/**
 * 手动补录一条漏掉的记录。
 * 只信任表单里的必要字段，其余（id / date / 文案 / 链接）由服务端推导，
 * 保证与飘屏采集写出的记录结构完全一致。
 */
async function addManualRecord(
  input?: BaoManualRecordInput,
): Promise<{ ok: boolean; message: string }> {
  if (!input) return { ok: false, message: "缺少记录内容" };
  const ts = parseBeijingTime(String(input.date ?? ""), String(input.time ?? ""));
  if (ts === null) return { ok: false, message: "日期或时间格式不正确" };
  const count = Math.floor(Number(input.count));
  if (!Number.isFinite(count) || count < 1) return { ok: false, message: "数量必须是 ≥1 的整数" };
  const senderUid = toPositiveInt(input.senderUid);
  const anchorUid = toPositiveInt(input.anchorUid);
  if (!senderUid) return { ok: false, message: "请填写用户 UID" };
  if (!anchorUid) return { ok: false, message: "请填写主播 UID" };

  // 昵称/头像/房间号全部由 UID 解析：使用 UID 合并，改名不会拆成两个榜单条目
  const [senderInfo, anchorInfo, room] = await Promise.all([
    getUserInfoByUid(senderUid),
    getUserInfoByUid(anchorUid),
    fetchRoomInfoByUid(anchorUid),
  ]);
  // getUserInfoByUid 查询失败会回退成「用户{uid}」，此时不采用；主播名可再退回房间接口返回的昵称
  const senderLookup = (senderInfo.name || "").trim();
  const anchorLookup = (anchorInfo.name || "").trim();
  const sender = senderLookup && senderLookup !== `用户${senderUid}` ? senderLookup : "";
  const anchor =
    (anchorLookup && anchorLookup !== `用户${anchorUid}` ? anchorLookup : "") ||
    (room.room?.uname || "").trim();
  if (!sender) {
    return { ok: false, message: "无法获取该用户 UID 的昵称，请稍后重试" };
  }
  if (!anchor) {
    return { ok: false, message: "无法获取该主播 UID 的昵称，请稍后重试" };
  }
  const senderFace = senderInfo.face || undefined;
  const anchorFace = anchorInfo.face || room.room?.face || undefined;
  const roomId = room.room?.roomId ?? 0;
  const date = shanghaiDate(ts);
  const link = roomId ? `https://live.bilibili.com/${roomId}` : "";

  if (input.kind === "synth") {
    const targets = await getSynthTargets();
    const target = targets.find((t) => t.activityId === input.activityId);
    if (!target) return { ok: false, message: "请选择有效的合成活动" };
    const record: SynthGiftRecord = {
      id: hashId(`manual|synth|${sender}|${anchor}|${roomId}|${target.giftId}|${ts}|${count}`),
      ts,
      date,
      sender,
      senderUid,
      senderFace,
      anchor,
      roomId,
      anchorUid,
      anchorFace,
      giftId: target.giftId,
      count,
      text: `${sender}投喂${anchor}${count}个${target.giftName}`,
      link,
      activityId: target.activityId,
      activityName: target.activityName,
      giftName: target.giftName,
    };
    const added = await synthStore.add(record);
    if (!added) {
      return { ok: false, message: "该记录已存在（同一时间/用户/主播/数量），未重复写入" };
    }
    synthStore.refresh();
    return { ok: true, message: `已补录合成记录：${sender} → ${anchor} ×${count}` };
  }

  const record: BaoCastleRecord = {
    id: hashId(`manual|castle|${sender}|${anchor}|${roomId}|${ts}|${count}`),
    ts,
    date,
    sender,
    senderUid,
    senderFace,
    anchor,
    roomId,
    anchorUid,
    anchorFace,
    giftId: 32132,
    count,
    text: `${sender}投喂${anchor}${count}个浪漫城堡`,
    link,
  };
  // 必须通过全局 service 写入：它与 /api/bao/* 读取的是同一份 store
  const service = await ensureBaoService();
  const added = await service.addRecord(record);
  if (!added) {
    return { ok: false, message: "该记录已存在（同一时间/用户/主播/数量），未重复写入" };
  }
  return { ok: true, message: `已补录城堡记录：${sender} → ${anchor} ×${count}` };
}

async function snapshot(): Promise<BaoListenerAdminSnapshot> {
  const service = await ensureBaoService();
  const targets = await getSynthTargets();
  const block = await loadBaoBlocklist();
  return {
    config: await getListenerAccountConfigView(),
    health: service.health(),
    monitor: await baoMonitor.snapshot(),
    notify: await getNotifyStatus(),
    startDate: await loadBaoStartDate(),
    synthTargets: targets.map((t) => ({
      activityId: t.activityId,
      activityName: t.activityName,
      giftName: t.giftName,
      giftId: t.giftId,
    })),
    blockedUsers: block.users,
    blockedAnchors: block.anchors,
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
  action?:
    | "setPrimary"
    | "addBackup"
    | "removeBackup"
    | "clear"
    | "reconnect"
    | "setStartDate"
    | "addRecord"
    | "addBlock"
    | "removeBlock"
    | "saveNotify"
    | "addNotifyKey"
    | "removeNotifyKey"
    | "testNotify";
  cookie?: string;
  source?: "session" | "tv";
  id?: string;
  /** 榜单起始日期：YYYY-MM-DD；空字符串表示清除 */
  date?: string;
  /** 手动补录的记录 */
  record?: BaoManualRecordInput;
  /** 屏蔽/取消屏蔽：user=送礼用户，anchor=主播 */
  blockKind?: "user" | "anchor";
  /** 屏蔽/取消屏蔽的 UID */
  uid?: number;
  /** 失效推送（Bark）：开关 / 服务器地址 / 推送级别 / 设备 Key */
  enabled?: boolean;
  serverUrl?: string;
  level?: string;
  key?: string;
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
    case "addRecord": {
      // 补录不能触发监听重连，直接返回
      const added = await addManualRecord(body.record);
      return NextResponse.json(
        {
          code: added.ok ? 0 : -1,
          message: added.message,
          data: added.ok ? await snapshot() : undefined,
        },
        { status: added.ok ? 200 : 400 },
      );
    }
    case "addBlock":
    case "removeBlock": {
      // 屏蔽只影响展示/统计，监听与落库照常
      const kind = body.blockKind === "anchor" ? "anchor" : "user";
      const changed = await setBaoBlockUid(kind, body.uid, body.action === "addBlock");
      if (changed.ok) {
        const service = await ensureBaoService();
        service.refresh();
        synthStore.refresh();
      }
      return NextResponse.json({
        code: changed.ok ? 0 : -1,
        message: changed.message,
        data: await snapshot(),
      });
    }
    case "saveNotify": {
      // 推送配置改动与监听连接无关，不触发重连
      const result = await setNotifyConfig({
        enabled: body.enabled,
        serverUrl: body.serverUrl,
        level: body.level,
      });
      return NextResponse.json({
        code: result.ok ? 0 : -1,
        message: result.message,
        data: await snapshot(),
      });
    }
    case "addNotifyKey": {
      const result = await addNotifyKey(body.key);
      return NextResponse.json({
        code: result.ok ? 0 : -1,
        message: result.message,
        data: await snapshot(),
      });
    }
    case "removeNotifyKey": {
      const result = await removeNotifyKey(String(body.id ?? ""));
      return NextResponse.json({
        code: result.ok ? 0 : -1,
        message: result.message,
        data: await snapshot(),
      });
    }
    case "testNotify": {
      const result = await sendTestNotify();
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
    // 同时记录凭证生命周期节点（后台设置监听账号 = 一次新凭证引入）
    if (body.action === "setPrimary" || body.action === "addBackup") {
      const uid = Number((body.cookie ?? "").match(/DedeUserID=(\d+)/i)?.[1] ?? 0);
      if (uid) recordCookieImport(uid, body.cookie ?? "", `后台设置监听账号（${body.action}）`);
    }
    const service = await ensureBaoService();
    service.restartWithLogin(`后台更新监听账号：${result.message}`);
  }
  return NextResponse.json({
    code: 0,
    message: result.message,
    data: await snapshot(),
  });
}
