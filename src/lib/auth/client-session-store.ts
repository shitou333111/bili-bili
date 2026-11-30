/**
 * Tauri 客户端会话状态的串行写入。
 *
 * 背景：B站 refresh_token 刷新是"一次性轮换"——刷新成功后 B站立即作废旧 Cookie，
 * 只有新 Cookie 有效。而本地会话状态是整份 JSON 的"读-改-写"：
 * 凭据刷新、昵称/头像刷新、切号、登出、删除账号都可能同时发生，
 * 后写入者若拿着更早的快照全量覆盖，就会把刚轮换出来的新凭据丢掉，
 * 本地留下一份已被 B站作废的旧 Cookie → 下次 cookie/info 直接 -101，
 * 只能重新扫码（这正是"刷新机制存在但没奏效"的一种典型表现）。
 *
 * 因此客户端的会话写入统一走这里：排队串行执行，并在锁内重新读取最新状态。
 */

import type { Platform } from "@/lib/platform/types";
import type { SessionState } from "@/lib/auth/session";

/** 全局写入队列：保证任意时刻只有一个"读-改-写"在进行 */
let writeChain: Promise<unknown> = Promise.resolve();

/**
 * 串行修改本地会话状态。
 * mutator 内直接修改传入的 state 即可；返回值会透传给调用方。
 * 注意：mutator 里不要再嵌套调用本函数（会等待自己而死锁）。
 */
export function mutateClientSessionState<T>(
  platform: Platform,
  mutator: (state: SessionState) => T | Promise<T>,
): Promise<T> {
  const task = writeChain.then(async () => {
    const state = await platform.getSessionState();
    const result = await mutator(state);
    await platform.setSessionState(state);
    return result;
  });
  // 前一个任务失败不阻断后续写入
  writeChain = task.catch(() => undefined);
  return task;
}
