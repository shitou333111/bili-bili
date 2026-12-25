import { NextResponse } from "next/server";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { getNotifyStatus } from "@/lib/bao/notify";
import {
  addMedicalGuardTarget,
  getMedicalGuardStatus,
  removeMedicalGuardTarget,
} from "@/lib/bao/medical-guard";
import type { MedicalGuardAdminSnapshot } from "@/lib/bao/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function snapshot(): Promise<MedicalGuardAdminSnapshot> {
  return {
    targets: await getMedicalGuardStatus(),
    notify: await getNotifyStatus(),
  };
}

export async function GET(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  return NextResponse.json({ code: 0, data: await snapshot() });
}

type Body = {
  action?: "add" | "remove";
  uid?: number | string;
};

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
  let result: { ok: boolean; message: string };
  switch (body.action) {
    case "add":
      result = await addMedicalGuardTarget(body.uid);
      break;
    case "remove":
      result = await removeMedicalGuardTarget(body.uid);
      break;
    default:
      return NextResponse.json({ code: -1, message: "未知操作" }, { status: 400 });
  }
  return NextResponse.json({
    code: result.ok ? 0 : -1,
    message: result.message,
    data: await snapshot(),
  });
}
