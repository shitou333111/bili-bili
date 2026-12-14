/**
 * 账号凭证生命周期日志（按月一个 JSONL，便于长期统计"账号有效期"）。
 *
 * 记录三类节点：
 *   valid   —— 登录态校验通过（账号当时可用）
 *   invalid —— 登录态校验判定失效（账号当时不可用）
 *   import  —— 客户端上报了新的 Cookie（续期完成，或后台重新设置监听账号）
 *
 * 同一账号的同一状态只记录**状态变化**的那一次，避免每次重连都刷屏。
 * 文件：.data/bao/credential-YYYY-MM.jsonl
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const DIR = path.join(process.cwd(), ".data", "bao");
/** 每个账号最近一次的校验状态（进程内存即可：进程重启后重新记录一次也无妨） */
const lastState = new Map<number, "valid" | "invalid">();
/** 串行追加，避免并发写交错 */
let chain: Promise<void> = Promise.resolve();

function fileFor(now: Date): string {
  return path.join(
    DIR,
    `credential-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}.jsonl`,
  );
}

function append(entry: Record<string, unknown>): void {
  const line = JSON.stringify(entry);
  chain = chain
    .then(async () => {
      await fs.mkdir(DIR, { recursive: true });
      await fs.appendFile(fileFor(new Date()), line + "\n", "utf8");
    })
    .catch(() => {
      /* 日志失败不影响业务 */
    });
}

/** Cookie 指纹（只用于区分不同凭证，不入库明文） */
export function credentialFingerprint(cookie: string): string {
  return createHash("sha1").update(cookie).digest("hex").slice(0, 8);
}

/** 登录态校验结果：仅在状态变化时落盘 */
export function recordLoginState(
  mid: number,
  state: "valid" | "invalid",
  extra?: Record<string, unknown>,
): void {
  if (!mid) return;
  if (lastState.get(mid) === state) return;
  lastState.set(mid, state);
  append({
    ts: Date.now(),
    at: new Date().toISOString(),
    event: state,
    mid,
    ...extra,
  });
}

/** 收到客户端上报的新 Cookie：说明该账号刚完成续期/重新设置 */
export function recordCookieImport(
  mid: number,
  cookie: string,
  reason: string,
): void {
  if (!mid) return;
  // 续期意味着账号重新可用：同步把状态标记为 valid，避免紧接着再写一条 valid
  lastState.set(mid, "valid");
  append({
    ts: Date.now(),
    at: new Date().toISOString(),
    event: "import",
    mid,
    reason,
    fp: credentialFingerprint(cookie),
  });
}
