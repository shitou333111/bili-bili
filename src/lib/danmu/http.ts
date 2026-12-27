import { NextResponse } from "next/server";

/**
 * 弹幕共享库接口的统一响应格式（与项目其他接口约定一致：HTTP 200 + { code, message, data }）
 * code: 0=成功，400=参数错误，401=未登录，402=积分不足，403=未解锁，404=不存在，500=服务端错误
 */
export function danmuJson<T = unknown>(code: number, message: string, data?: T) {
  return NextResponse.json({ code, message, data }, { status: 200 });
}

export function danmuError(message: string, code = 500, data?: unknown) {
  return danmuJson(code, message, data);
}
