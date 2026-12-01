import { NextResponse } from "next/server";
import { validateAdminSession, getAdminSid } from "@/lib/auth/admin";
import { readSponsors, upsertSponsor, removeSponsor } from "@/lib/sponsors";

export const dynamic = "force-dynamic";

/** 管理后台：读取赞助名单 */
export async function GET(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  return NextResponse.json({ code: 0, data: { sponsors: await readSponsors() } });
}

/**
 * 管理后台：添加/覆盖赞助金额、删除赞助记录
 * - action=add：{ uid, amount }（同一 UID 再次添加会覆盖金额）
 * - action=remove：{ uid }
 */
export async function POST(request: Request) {
  if (!(await validateAdminSession(getAdminSid(request)))) {
    return NextResponse.json({ code: 403, message: "forbidden" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ code: -1, message: "请求体不合法" }, { status: 400 });
  }
  const uid = Math.floor(Number(body.uid));
  if (!Number.isInteger(uid) || uid <= 0) {
    return NextResponse.json({ code: -1, message: "UID 必须是正整数" }, { status: 400 });
  }

  if (body.action === "remove") {
    const sponsors = await removeSponsor(uid);
    return NextResponse.json({ code: 0, data: { sponsors } });
  }

  if (body.action === "add") {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ code: -1, message: "打赏金额必须大于 0" }, { status: 400 });
    }
    const sponsors = await upsertSponsor(uid, amount);
    return NextResponse.json({ code: 0, data: { sponsors } });
  }

  return NextResponse.json({ code: -1, message: "操作不合法" }, { status: 400 });
}
