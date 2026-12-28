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
 * 跨进程防护：Tauri 端 setSessionState 由 Rust client_state_set 落盘（原子写 + 按 updatedAt
 * 凭证单调合并 + 回读校验），即使仍有旧版本/外部进程共存，旧快照也不会把新轮换的凭证盖回去。
 */

import type { Platform } from "@/lib/platform/types";
import type { AuthSession, SessionState } from "@/lib/auth/session";

/** 全局写入队列：保证任意时刻只有一个"读-改-写"在进行 */
let writeChain: Promise<unknown> = Promise.resolve();

/** 读取浏览器本地残留的 sid（仅 WebView/浏览器环境有值） */
function readStoredSid(): string | null {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem("bili_live_sid") : null;
  } catch {
    return null;
  }
}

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

/**
 * 解析当前生效会话。
 * 当本地会话状态里的 currentSid 丢失/悬空（如切换账号后旧进程回写状态、异常退出），
 * 但浏览器仍残留一个指向现存会话的 sid（bili_live_sid）时自动恢复 currentSid，
 * 避免"本地还有会话和有效凭证，却被判定未登录"而卡在加载中。
 */
export async function resolveClientActiveSession(
  platform: Platform,
): Promise<{ state: SessionState; session: AuthSession | undefined }> {
  const state = await platform.getSessionState();
  const current = state.sessions.find((s) => s.sid === state.currentSid);
  if (current) return { state, session: current };

  const storedSid = readStoredSid();
  if (!storedSid) return { state, session: undefined };
  const recovered = state.sessions.find((s) => s.sid === storedSid);
  if (!recovered) return { state, session: undefined };

  const next = await mutateClientSessionState(platform, (s) => {
    // 锁内重新判断：仅当 currentSid 仍悬空时恢复，避免覆盖刚发生的切号
    if (!s.sessions.some((x) => x.sid === s.currentSid) && s.sessions.some((x) => x.sid === recovered.sid)) {
      s.currentSid = recovered.sid;
    }
    return s;
  });
  return { state: next, session: next.sessions.find((s) => s.sid === next.currentSid) };
}
